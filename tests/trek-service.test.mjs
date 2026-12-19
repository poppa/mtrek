import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { register } from 'node:module';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

// A new database is created and dropped. No existing database tables are changed.
const baseUrl = process.env.TEST_DATABASE_URL;
if (!baseUrl)
	throw new Error(
		'Set TEST_DATABASE_URL to a disposable PostgreSQL server with CREATE DATABASE permission.'
	);
const databaseName = `mtrek_test_${randomUUID().replaceAll('-', '')}`;
const admin = new pg.Pool({ connectionString: baseUrl });
const testUrl = new URL(baseUrl);
testUrl.pathname = `/${databaseName}`;
let pool;
let service;
let parseCuratedAlbums;
let parseNamedRounds;
let databaseCreated = false;

before(async () => {
	await admin.query(`CREATE DATABASE "${databaseName}"`);
	databaseCreated = true;
	register('./typescript-loader.mjs', import.meta.url, {
		data: { databaseUrl: testUrl.href }
	});
	({ pool } = await import('../src/lib/server/db/index.ts'));
	await pool.query(
		await readFile(
			new URL('../drizzle/0000_rapid_lady_bullseye.sql', import.meta.url),
			'utf8'
		)
	);
	await pool.query(`INSERT INTO "user" (id, name) VALUES ('legacy-owner', 'Legacy');
		INSERT INTO trek (id, name, "startYear", "endYear", "inviteCode", "createdBy") VALUES ('legacy-trek', 'Legacy years', 1990, 1999, 'legacy-invite', 'legacy-owner');`);
	await pool.query(
		await readFile(
			new URL('../drizzle/0001_curated_treks.sql', import.meta.url),
			'utf8'
		)
	);
	await pool.query(
		await readFile(
			new URL('../drizzle/0002_powerful_shooting_star.sql', import.meta.url),
			'utf8'
		)
	);
	await pool.query(
		await readFile(
			new URL('../drizzle/0003_spotty_guardsmen.sql', import.meta.url),
			'utf8'
		)
	);
	await pool.query(
		await readFile(
			new URL('../drizzle/0004_sour_union_jack.sql', import.meta.url),
			'utf8'
		)
	);
	await pool.query(`
		INSERT INTO trek (id, name, type, status, "inviteCode", "createdBy")
			VALUES ('legacy-named', 'Legacy named', 'named', 'completed', 'named-invite', 'legacy-owner');
		INSERT INTO trek_participant ("trekId", "userId", role)
			VALUES ('legacy-named', 'legacy-owner', 'owner');
		INSERT INTO trek_round (id, "trekId", position, name, status, "completedAt")
			VALUES ('legacy-named-round', 'legacy-named', 1, 'Legacy round', 'completed', now());
		INSERT INTO album_selection (id, "roundId", "userId", "albumName", "artistName")
			VALUES ('legacy-named-pick', 'legacy-named-round', 'legacy-owner', 'Legacy album', 'Legacy artist');
		INSERT INTO rating (id, "selectionId", "userId", "scoreTenth")
			VALUES ('legacy-named-score', 'legacy-named-pick', 'legacy-owner', 45);
	`);
	await pool.query(
		await readFile(
			new URL('../drizzle/0005_named_round_album_aliases.sql', import.meta.url),
			'utf8'
		)
	);
	await pool.query(
		await readFile(
			new URL('../drizzle/0006_trek_description.sql', import.meta.url),
			'utf8'
		)
	);
	service = await import('../src/lib/server/trek-service.ts');
	({ parseCuratedAlbums } = await import('../src/lib/curated-albums.ts'));
	({ parseNamedRounds } = await import('../src/lib/named-rounds.ts'));
});

after(async () => {
	await pool?.end();
	if (databaseCreated) await admin.query(`DROP DATABASE "${databaseName}"`);
	await admin.end();
});

async function user() {
	const id = randomUUID();
	await pool.query('INSERT INTO "user" (id, name) VALUES ($1, $2)', [
		id,
		`Listener ${id}`
	]);
	return id;
}

async function curated(size = 3, secret = false) {
	const owner = await user();
	const albums = Array.from({ length: size }, (_, n) => ({
		albumName: `Album ${n}`,
		artistName: 'Artist',
		releaseDate: '2000',
		spotifyAlbumId: n === 0 ? 'spotify-album' : null
	}));
	const id = await service.createTrek({
		name: 'Curated test',
		type: 'curated',
		userId: owner,
		secret,
		albums
	});
	const detail = await service.getTrekDetail(id, owner);
	return { id, owner, albums, invite: detail.trek.inviteCode, detail };
}

async function rate(id, userId, selectionId, scoreTenth = 40) {
	await service.rateSelection({ trekId: id, userId, selectionId, scoreTenth });
}

test('a Curator can publish an ordered Public Trek for signed-out visitors', async () => {
	const owner = await user();
	const id = await service.createTrek({
		type: 'public',
		name: 'Essential Hip Hop',
		description: ' Start here. ',
		userId: owner,
		albums: [
			{ albumName: 'Second alphabetically', artistName: 'Artist' },
			{ albumName: 'First alphabetically', artistName: 'Artist' }
		]
	});
	const preview = await service.getPublicTrekDetail(id);
	assert.deepEqual(preview.trek, {
		id,
		name: 'Essential Hip Hop',
		description: 'Start here.'
	});
	assert.deepEqual(
		preview.albums.map(({ albumName, position }) => [albumName, position]),
		[
			['Second alphabetically', 1],
			['First alphabetically', 2]
		]
	);
	const creatorView = await service.getPublicTrekDetail(id, owner);
	assert.equal(creatorView.isCurator, true);
	assert.equal(creatorView.progress, null);
	assert.deepEqual(await service.listTreksForUser(owner), []);
	await assert.rejects(
		service.createTrek({
			type: 'public',
			name: 'Empty',
			userId: owner,
			albums: []
		}),
		/Add at least one album/
	);
});

test('Public Trek participants advance independently and late listeners start from the beginning', async () => {
	const first = await user();
	const second = await user();
	const late = await user();
	const id = await service.createTrek({
		type: 'public',
		name: 'Independent listening',
		userId: first,
		albums: [
			{ albumName: 'First', artistName: 'Artist' },
			{ albumName: 'Second', artistName: 'Artist' }
		]
	});
	const {
		albums: [opening, finale]
	} = await service.getPublicTrekDetail(id);
	await assert.rejects(rate(id, first, opening.id), { status: 403 });
	await Promise.all([
		service.joinPublicTrek(id, first),
		service.joinPublicTrek(id, second)
	]);
	await assert.rejects(rate(id, first, finale.id), { status: 409 });
	await Promise.all([rate(id, first, opening.id), rate(id, first, opening.id)]);
	await service.joinPublicTrek(id, first);
	assert.deepEqual((await service.getPublicTrekDetail(id, first)).progress, {
		ratedCount: 1,
		currentPickId: finale.id
	});
	assert.deepEqual((await service.getPublicTrekDetail(id, second)).progress, {
		ratedCount: 0,
		currentPickId: opening.id
	});
	await rate(id, first, finale.id);
	await rate(id, second, opening.id);
	await rate(id, second, finale.id);
	assert.deepEqual((await service.getPublicTrekDetail(id, first)).progress, {
		ratedCount: 2,
		currentPickId: null
	});
	await service.joinPublicTrek(id, late);
	assert.deepEqual((await service.getPublicTrekDetail(id, late)).progress, {
		ratedCount: 0,
		currentPickId: opening.id
	});
});

test('Public Trek Curators manage details and a successful join protects the Trek from deletion', async () => {
	const owner = await user();
	const listener = await user();
	const create = () =>
		service.createTrek({
			type: 'public',
			name: 'Original',
			userId: owner,
			albums: [{ albumName: 'First', artistName: 'Artist' }]
		});
	const id = await create();
	assert.equal(
		(await service.getTrekEditData(id, owner)).canEditStructure,
		false
	);
	await service.updateTrek({ trekId: id, userId: owner, name: 'Edited' });
	await assert.rejects(
		service.updateTrek({ trekId: id, userId: listener, name: 'Unauthorized' }),
		{ status: 403 }
	);
	await assert.rejects(
		service.updateTrek({
			trekId: id,
			userId: owner,
			name: 'Reordered',
			configuration: {
				type: 'curated',
				roundOrder: 'consecutive',
				albums: [],
				secret: false
			}
		}),
		{ status: 409 }
	);
	await assert.rejects(service.deleteTrek({ trekId: id, userId: listener }), {
		status: 403
	});
	await service.deleteTrek({ trekId: id, userId: owner });
	await assert.rejects(service.getPublicTrekDetail(id), { status: 404 });

	const contested = await create();
	const [join, deletion] = await Promise.allSettled([
		service.joinPublicTrek(contested, listener),
		service.deletePublicTrek({ trekId: contested, userId: owner })
	]);
	if (join.status === 'fulfilled') {
		assert.equal(deletion.status, 'rejected');
		assert.equal(deletion.reason.status, 409);
		await service.updateTrek({
			trekId: contested,
			userId: owner,
			name: 'After joining'
		});
		const joined = await service.getPublicTrekDetail(contested, listener);
		assert.equal(joined.trek.name, 'After joining');
		assert.deepEqual(joined.progress, {
			ratedCount: 0,
			currentPickId: joined.albums[0].id
		});
	} else {
		assert.equal(deletion.status, 'fulfilled');
		assert.equal(join.reason.status, 404);
	}
});

test('Public Trek discovery searches published Trek titles only', async () => {
	const owner = await user();
	const albums = [{ albumName: 'First', artistName: 'Artist' }];
	const id = await service.createTrek({
		type: 'public',
		userId: owner,
		name: 'Essential R&B',
		albums
	});
	await service.createTrek({
		type: 'curated',
		userId: owner,
		name: 'Other Essential R&B',
		albums
	});
	await service.createTrek({
		type: 'public',
		userId: owner,
		name: 'Hip Hop',
		description: 'Essential R&B',
		albums
	});
	assert.deepEqual(
		(await service.listPublicTreks(' r&b ')).map((trek) => trek.id),
		[id]
	);
	assert.deepEqual(await service.listPublicTreks('r_b'), []);
});

test('the latest Public Trek previews respect the limit and publication order', async () => {
	const owner = await user();
	const albums = [{ albumName: 'First', artistName: 'Artist' }];
	const published = [];
	for (const name of ['Oldest', 'Earlier', 'Recent', 'Latest']) {
		published.unshift(
			await service.createTrek({ type: 'public', userId: owner, name, albums })
		);
	}
	await service.createTrek({
		type: 'curated',
		userId: owner,
		name: 'Group listening',
		albums
	});
	assert.deepEqual(
		(await service.listPublicTreks('', 3)).map((trek) => trek.id),
		published.slice(0, 3)
	);
});

test('Public Trek rankings include new Ratings and update when a listener edits a Rating', async () => {
	const owner = await user();
	const listener = await user();
	const id = await service.createTrek({
		type: 'public',
		name: 'Shared rankings',
		userId: owner,
		albums: [
			{ albumName: 'First', artistName: 'Artist' },
			{ albumName: 'Second', artistName: 'Artist' }
		]
	});
	const {
		albums: [first, second],
		rankings
	} = await service.getPublicTrekDetail(id);
	assert.deepEqual(rankings, []);
	await service.joinPublicTrek(id, owner);
	await service.joinPublicTrek(id, listener);
	await rate(id, owner, first.id, 0);
	const scores = async () =>
		(await service.getPublicTrekDetail(id)).rankings.map(
			({ id, averageScore, ratingCount }) => [id, averageScore, ratingCount]
		);
	assert.deepEqual(await scores(), [[first.id, '0', 1]]);
	await rate(id, listener, first.id, 40);
	assert.deepEqual(await scores(), [[first.id, '2', 2]]);
	await service.rateSelection({
		trekId: id,
		userId: owner,
		selectionId: first.id,
		scoreTenth: 50,
		note: 'Changed my mind'
	});
	assert.deepEqual(await scores(), [[first.id, '4.5', 2]]);
	assert.equal(
		(await service.getPublicTrekDetail(id, owner)).progress.currentPickId,
		second.id
	);
	assert.ok(
		(await service.getPublicTrekDetail(id)).albums.every(
			(album) => album.rating === null
		)
	);
	assert.equal(
		(await service.getRankedAlbumsForUser(owner))[0].ratingNote,
		'Changed my mind'
	);
});

test('Public Trek dashboard status and completion totals belong to each listener', async () => {
	const owner = await user();
	const first = await user();
	const second = await user();
	const trekId = await service.createTrek({
		type: 'public',
		userId: owner,
		name: 'Completion stats',
		albums: [{ albumName: 'First', artistName: 'Artist' }]
	});
	const {
		albums: [album]
	} = await service.getPublicTrekDetail(trekId);
	await service.joinPublicTrek(trekId, first);
	await service.joinPublicTrek(trekId, second);
	await rate(trekId, first, album.id);
	const [done] = await service.listTreksForUser(first);
	const [active] = await service.listTreksForUser(second);
	assert.deepEqual(
		[done.status, done.completedRoundCount, done.totalRoundCount],
		['completed', 1, 1]
	);
	assert.deepEqual(
		[active.status, active.completedRoundCount, active.totalRoundCount],
		['active', 0, 1]
	);
	assert.deepEqual(await service.listTreksForUser(owner), []);
	assert.equal((await service.getPersonalStats(owner)).completedTreks, 0);
	assert.equal((await service.getPersonalStats(first)).completedTreks, 1);
	assert.equal((await service.getPersonalStats(first)).ratedAlbums, 1);
	assert.equal((await service.getPersonalStats(second)).completedTreks, 0);
});

test('Album search includes the full lineup of joined Public Treks', async () => {
	const owner = await user();
	const listener = await user();
	const trekId = await service.createTrek({
		type: 'public',
		userId: owner,
		name: 'Searchable Public Trek',
		albums: [
			{ albumName: 'Opening', artistName: 'Artist' },
			{ albumName: 'Finale', artistName: 'Another Artist' }
		]
	});
	const search = (viewerId, query) =>
		service.searchAlbumPicks({ viewerId, query, trekId, page: 1, limit: 20 });
	assert.equal((await search(listener, 'Finale')).total, 0);
	await service.joinPublicTrek(trekId, listener);
	assert.equal((await search(listener, '')).total, 2);
	const [result] = (await search(listener, 'Another Artist')).albums;
	assert.deepEqual(
		[result.albumName, result.roundPosition, result.trekType],
		['Finale', 2, 'public']
	);
	assert.deepEqual(await service.listAlbumSearchTreks(listener), [
		{ id: trekId, name: 'Searchable Public Trek' }
	]);
	assert.equal((await search(owner, 'Finale')).total, 0);
});

test('album search matches visible artist and title fragments and pages exact matches first', async () => {
	const listener = await user();
	const trekId = await service.createTrek({
		name: 'Miles Davis listening',
		userId: listener,
		type: 'curated',
		secret: true,
		roundOrder: 'consecutive',
		albums: [
			{ albumName: 'Kind of Blue', artistName: 'Miles Davis' },
			{ albumName: 'Kind of Blue (Live %_)', artistName: 'Miles Davis' },
			{ albumName: 'Blue Revisited', artistName: 'Miles Davis' }
		]
	});
	const original = await service.getTrekDetail(trekId, listener);
	await rate(trekId, listener, original.selections[0].id);
	await service.createTrek({
		name: 'Another listener’s Trek',
		userId: await user(),
		type: 'curated',
		albums: [{ albumName: 'Blue Sessions', artistName: 'Miles Davis' }]
	});

	const search = (query, paging = { page: 1, limit: 20 }) =>
		service.searchAlbumPicks({ viewerId: listener, query, ...paging });
	const fragments = await search('  bLuE   mile  ');
	assert.equal(fragments.total, 2);
	assert.deepEqual(
		fragments.albums.map((album) => [album.albumName, album.roundStatus]),
		[
			['Kind of Blue (Live %_)', 'rating'],
			['Kind of Blue', 'completed']
		]
	);
	const first = await search('Kind of Blue', { page: 1, limit: 1 });
	const second = await search('Kind of Blue', { page: 2, limit: 1 });
	assert.equal(first.total, 2);
	assert.equal(first.albums[0].albumName, 'Kind of Blue');
	assert.equal(second.albums[0].albumName, 'Kind of Blue (Live %_)');
	assert.deepEqual(
		(await search('%_')).albums.map((album) => album.albumName),
		['Kind of Blue (Live %_)']
	);
	assert.equal((await search('   ')).total, 0);

	const otherTrekId = await service.createTrek({
		name: 'Another Miles Davis Trek',
		userId: listener,
		type: 'curated',
		albums: [{ albumName: 'Kind of Blue', artistName: 'Miles Davis' }]
	});
	const other = await service.getTrekDetail(otherTrekId, listener);
	// Force a timestamp tie so neighboring pages also exercise the ordering tie-breaker.
	await pool.query(
		'UPDATE album_selection SET "createdAt" = $1 WHERE id = ANY($2)',
		['2000-01-01', [original.selections[0].id, other.selections[0].id]]
	);
	const tiedFirst = await search('Kind of Blue', { page: 1, limit: 1 });
	const tiedSecond = await search('Kind of Blue', { page: 2, limit: 1 });
	assert.equal(tiedFirst.total, 3);
	assert.deepEqual(
		new Set([tiedFirst.albums[0].trekId, tiedSecond.albums[0].trekId]),
		new Set([trekId, otherTrekId])
	);
	assert.equal(
		(await search('Kind of Blue', { page: 1, limit: 1 })).albums[0].id,
		tiedFirst.albums[0].id
	);
});

test('album search can browse one Trek and scopes options and direct links to membership', async () => {
	const listener = await user();
	const createTrek = (name, userId) =>
		service.createTrek({
			name,
			userId,
			type: 'curated',
			albums: [{ albumName: name, artistName: 'Trek search artist' }]
		});
	const first = await createTrek('First Trek', listener);
	const second = await createTrek('Second Trek', listener);
	const inaccessible = await createTrek('Private Trek', await user());
	const search = (trekId, query = '') =>
		service.searchAlbumPicks({
			viewerId: listener,
			trekId,
			query,
			page: 1,
			limit: 20
		});

	assert.equal((await search(first, 'trek search')).total, 1);
	assert.deepEqual(
		(await search(first)).albums.map((album) => [
			album.trekId,
			album.albumName
		]),
		[[first, 'First Trek']]
	);
	assert.equal((await search(inaccessible, 'trek search')).total, 0);
	assert.equal((await search('missing-trek')).total, 0);
	assert.equal(
		(
			await service.searchAlbumPicks({
				viewerId: listener,
				trekId: first,
				query: '',
				page: 0,
				limit: 1
			})
		).albums[0].trekId,
		first
	);
	assert.deepEqual(
		(await service.listAlbumSearchTreks(listener)).map((trek) => trek.id),
		[first, second]
	);
});

test('album search puts a replaced year-round pick ahead of older picks', async () => {
	const owner = await user();
	const friend = await user();
	const trekId = await service.createTrek({
		name: 'Search replacement test',
		userId: owner,
		startYear: 2000,
		endYear: 2000
	});
	const { trek } = await service.getTrekDetail(trekId, owner);
	await service.joinTrek(trek.inviteCode, friend);
	await service.joinTrek(trek.inviteCode, await user());
	await service.selectAlbum(trekId, owner, {
		albumName: 'First',
		artistName: 'Artist'
	});
	await service.selectAlbum(trekId, friend, {
		albumName: 'Second',
		artistName: 'Artist'
	});
	await service.selectAlbum(trekId, owner, {
		albumName: 'Replacement',
		artistName: 'Artist'
	});

	const result = await service.searchAlbumPicks({
		viewerId: owner,
		trekId,
		query: '',
		page: 1,
		limit: 20
	});
	assert.deepEqual(
		result.albums.map((album) => album.albumName),
		['Replacement', 'Second']
	);
});

test('album search filters by who added a pick independently of who rated it', async () => {
	const { id, owner, invite, detail } = await curated(1);
	const listener = await user();
	await service.joinTrek(invite, listener);

	const search = (addedById, query = '', trekId = id) =>
		service.searchAlbumPicks({
			viewerId: listener,
			trekId,
			addedById,
			query,
			page: 1,
			limit: 20
		});
	const visible = await search(owner);
	assert.equal(visible.total, 1);
	assert.equal(visible.albums[0].albumName, detail.selections[0].albumName);
	assert.equal(visible.albums[0].roundStatus, 'rating');
	await rate(id, listener, detail.selections[0].id);
	assert.equal((await search(listener)).total, 0);
	assert.equal((await search(owner, 'album artist')).total, 1);
	assert.equal((await search(owner, 'no match')).total, 0);
	assert.equal((await search('missing-listener')).total, 0);
	assert.equal((await search(owner, '', 'missing-trek')).total, 0);
	assert.deepEqual(
		(await service.listAlbumSearchListeners(listener, id)).map(
			(listener) => listener.id
		),
		[owner]
	);
	assert.deepEqual(
		await service.listAlbumSearchListeners(listener, 'missing-trek'),
		[]
	);
});

test('migration preserves existing year-based Treks', async () => {
	const {
		rows: [trek]
	} = await pool.query('SELECT * FROM trek WHERE id = $1', ['legacy-trek']);
	assert.equal(trek.type, 'years');
	assert.equal(trek.description, null);
	assert.equal(trek.secret, false);
	assert.equal(trek.roundOrder, 'random');
	assert.equal(trek.startYear, 1990);
	assert.equal(trek.endYear, 1999);
});

test('curated list validation rejects empty, malformed and duplicate albums', () => {
	for (const value of [
		null,
		[],
		[{}],
		[{ albumName: 1, artistName: 'Artist' }]
	])
		assert.throws(() => parseCuratedAlbums(value));
	const album = {
		albumName: ' Album ',
		artistName: 'Artist',
		spotifyAlbumId: 'id'
	};
	assert.equal(parseCuratedAlbums([album])[0].albumName, 'Album');
	assert.throws(() =>
		parseCuratedAlbums([album, { ...album, albumName: 'Other' }])
	);
	assert.throws(() =>
		parseCuratedAlbums([album, { albumName: 'album', artistName: 'artist' }])
	);
	assert.throws(() =>
		parseCuratedAlbums([{ ...album, externalUrl: 'javascript:alert(1)' }])
	);
});

test('named round validation requires a name and trims descriptions', () => {
	assert.throws(() => parseNamedRounds([]));
	assert.throws(() => parseNamedRounds([{}]));
	assert.deepEqual(
		parseNamedRounds([
			{ name: '  Dream pop  ', description: '  Soft focus  ' }
		]),
		[{ name: 'Dream pop', description: 'Soft focus' }]
	);
});

test('creation starts one album, all participants must rate, final ratings advance exactly once', async () => {
	const { id, owner, invite, detail } = await curated();
	const friend = await user();
	await service.joinTrek(invite, friend);
	assert.equal(detail.trek.type, 'curated');
	assert.equal(detail.trek.startYear, null);
	assert.equal(detail.currentRound.year, null);
	assert.equal(detail.currentRound.status, 'rating');
	assert.equal(detail.selections.length, 1);
	assert.equal(detail.curatedAlbums.length, 3);
	const selectionId = detail.selections[0].id;
	await rate(id, owner, selectionId);
	let current = await service.getTrekDetail(id, friend);
	assert.equal(current.currentRound.id, detail.currentRound.id);
	assert.equal(current.progress.ratingCount, 1);
	assert.equal(current.progress.requiredRatingCount, 2);
	await rate(id, friend, selectionId);
	current = await service.getTrekDetail(id, owner);
	assert.equal(current.rounds.length, 2);
	assert.equal(current.progress.completedYears, 1);
	assert.notEqual(
		current.currentRound.curatedAlbumId,
		detail.currentRound.curatedAlbumId
	);
	// Concurrent ratings and requests to advance must not skip or duplicate albums.
	await Promise.all([
		rate(id, owner, current.selections[0].id),
		rate(id, friend, current.selections[0].id),
		service.advanceTrek(id, owner)
	]);
	current = await service.getTrekDetail(id, owner);
	assert.equal(current.rounds.length, 3);
	assert.equal(
		new Set(current.rounds.map((round) => round.curatedAlbumId)).size,
		3
	);
	await Promise.all([
		rate(id, owner, current.selections[0].id),
		rate(id, friend, current.selections[0].id)
	]);
	current = await service.getTrekDetail(id, owner);
	assert.equal(current.trek.status, 'completed');
	assert.equal(current.currentRound, null);
	assert.equal(current.progress.completedYears, 3);
	assert.equal(current.rankedAlbums.length, 3);
	assert.deepEqual(
		current.rankedAlbums.map((album) => album.rank),
		[1, 1, 1]
	);
	assert.equal(current.rankedYears.length, 0);
	assert.equal(current.rankedYearsCount, 0);
	assert.equal(
		(
			await service.getRankedConcludedYearsForTrek(
				undefined,
				{ limit: 0, offset: 0 },
				owner
			)
		).length,
		0
	);
	assert.equal((await service.getRankedAlbumsForUser(owner)).length, 3);
	const stats = await service.getPersonalStats(owner);
	assert.equal(stats.completedTreks, 1);
	assert.equal(stats.ratedAlbums, 3);
	assert.equal(stats.averageRating, '4');
	assert.equal(stats.communityAverageRating, '4');
	assert.equal(stats.ratingDifference, 0);
	assert.deepEqual(stats.topArtists, [{ artistName: 'Artist', albumCount: 3 }]);
	assert.equal(
		(
			await service.getConcludedAlbumRoundDetail({
				trekId: id,
				userId: owner,
				roundId: detail.currentRound.id
			})
		).summary.ratingCount,
		2
	);
	await assert.rejects(service.joinTrek(invite, await user()));
});

test('personal stats compare a listener with all ratings on the same albums', async () => {
	const { id, owner, invite, detail } = await curated(1);
	const friend = await user();
	await service.joinTrek(invite, friend);
	await rate(id, owner, detail.selections[0].id, 50);
	await rate(id, friend, detail.selections[0].id, 30);

	const stats = await service.getPersonalStats(owner);
	assert.equal(stats.completedTreks, 1);
	assert.equal(stats.ratedAlbums, 1);
	assert.equal(stats.averageRating, '5');
	assert.equal(stats.communityAverageRating, '4');
	assert.equal(stats.ratingDifference, 1);
});

test('secret curated albums are concealed from participants until revealed', async () => {
	const { owner, invite, detail } = await curated(3, true);
	const friend = await user();
	const id = await service.joinTrek(invite, friend);
	const participantDetail = await service.getTrekDetail(id, friend);
	const revealedId = participantDetail.currentRound.curatedAlbumId;

	assert.equal(detail.trek.secret, true);
	assert.equal(
		detail.curatedAlbums.every((album) => album.isRevealed),
		true
	);
	assert.equal(
		participantDetail.curatedAlbums.find((album) => album.id === revealedId)
			.isRevealed,
		true
	);
	for (const album of participantDetail.curatedAlbums.filter(
		(album) => album.id !== revealedId
	)) {
		const realAlbum = detail.curatedAlbums.find(
			(candidate) => candidate.id === album.id
		);
		assert.equal(album.isRevealed, false);
		assert.notEqual(album.albumName, realAlbum.albumName);
		assert.notEqual(album.artistName, realAlbum.artistName);
		assert.equal(textShape(album.albumName), textShape(realAlbum.albumName));
		assert.equal(textShape(album.artistName), textShape(realAlbum.artistName));
		assert.equal(album.spotifyAlbumId, null);
		assert.equal(album.imageUrl, null);
		assert.equal(album.externalUrl, null);
	}

	await rate(id, owner, participantDetail.selections[0].id);
	await rate(id, friend, participantDetail.selections[0].id);
	const advancedDetail = await service.getTrekDetail(id, friend);
	assert.equal(
		advancedDetail.curatedAlbums.filter((album) => album.isRevealed).length,
		2
	);
	assert.notEqual(
		advancedDetail.curatedAlbums.find(
			(album) => album.id === advancedDetail.currentRound.curatedAlbumId
		).albumName,
		participantDetail.curatedAlbums.find(
			(album) => album.id === advancedDetail.currentRound.curatedAlbumId
		).albumName
	);
});

test('owners can edit trek configuration before another participant joins', async () => {
	const { id, owner, detail } = await curated(2);
	const description = 'Record store finds\nWeekends only';
	const detailsOnly = await service.updateTrek({
		trekId: id,
		userId: owner,
		name: 'Updated details',
		description: `  ${description}  `,
		configuration: {
			type: 'curated',
			albums: detail.curatedAlbums,
			secret: detail.trek.secret,
			roundOrder: detail.trek.roundOrder
		}
	});
	assert.equal(detailsOnly.structureUpdated, false);
	const withDescription = await service.getTrekDetail(id, owner);
	assert.equal(withDescription.trek.description, description);
	assert.equal(withDescription.selections[0].id, detail.selections[0].id);
	await assert.rejects(
		service.updateTrek({
			trekId: id,
			userId: owner,
			name: 'Changed type',
			configuration: {
				type: 'years',
				startYear: 2000,
				endYear: 2001,
				roundOrder: 'consecutive'
			}
		}),
		/The trek type cannot be changed/
	);

	const albums = [
		{ albumName: 'First replacement', artistName: 'New artist' },
		{ albumName: 'Second replacement', artistName: 'Other artist' },
		{ albumName: 'Third replacement', artistName: 'Final artist' }
	];
	const result = await service.updateTrek({
		trekId: id,
		userId: owner,
		name: 'Edited curated trek',
		configuration: {
			type: 'curated',
			albums,
			secret: true,
			roundOrder: 'consecutive'
		}
	});
	assert.equal(result.structureUpdated, true);

	const edited = await service.getTrekDetail(id, owner);
	assert.equal(edited.trek.name, 'Edited curated trek');
	assert.equal(edited.trek.description, description);
	assert.equal(edited.trek.type, 'curated');
	assert.equal(edited.trek.secret, true);
	assert.equal(edited.trek.roundOrder, 'consecutive');
	assert.equal(edited.curatedAlbums.length, 3);
	assert.deepEqual(
		edited.curatedAlbums.map((album) => album.albumName),
		albums.map((album) => album.albumName)
	);
	assert.equal(edited.rounds.length, 1);
	assert.equal(edited.selections[0].albumName, 'First replacement');
	assert.notEqual(edited.selections[0].id, detail.selections[0].id);
	assert.equal(edited.progress.ratingCount, 0);
});

test('after a participant joins the owner can edit the name and description', async () => {
	const { id, owner, invite, detail } = await curated(2);
	const friend = await user();
	await service.joinTrek(invite, friend);
	const before = await service.getTrekEditData(id, owner);
	assert.equal(before.canEditStructure, false);
	await assert.rejects(service.getTrekEditData(id, friend));
	await assert.rejects(
		service.updateTrek({ trekId: id, userId: friend, name: 'Not allowed' })
	);

	const result = await service.updateTrek({
		trekId: id,
		userId: owner,
		name: 'Renamed trek',
		description: 'Two albums to explore',
		configuration: {
			type: 'curated',
			albums: [{ albumName: 'Should not appear', artistName: 'Nobody' }],
			secret: true,
			roundOrder: 'consecutive'
		}
	});
	assert.equal(result.structureUpdated, false);

	const after = await service.getTrekEditData(id, owner);
	assert.equal(after.trek.name, 'Renamed trek');
	assert.equal(after.trek.description, 'Two albums to explore');
	assert.equal(after.trek.secret, before.trek.secret);
	assert.equal(after.trek.roundOrder, before.trek.roundOrder);
	assert.deepEqual(
		after.albums.map((album) => album.albumName),
		before.albums.map((album) => album.albumName)
	);
	await service.updateTrek({
		trekId: id,
		userId: owner,
		name: after.trek.name,
		description: '   '
	});
	const cleared = await service.getTrekDetail(id, friend);
	assert.equal(cleared.trek.description, null);
	assert.equal(cleared.currentRound.id, detail.currentRound.id);
});

test('year and named trek settings can be edited before participants join', async () => {
	const owner = await user();
	const yearsId = await service.createTrek({
		name: 'Years',
		description: '  Explore the early 2000s\nPick your favorites  ',
		userId: owner,
		startYear: 2000,
		endYear: 2002
	});
	const createdYears = await service.getTrekDetail(yearsId, owner);
	const invitation = await service.getTrekByInviteCode(
		createdYears.trek.inviteCode
	);
	assert.equal(
		invitation.description,
		'Explore the early 2000s\nPick your favorites'
	);
	await service.updateTrek({
		trekId: yearsId,
		userId: owner,
		name: 'Edited years',
		configuration: {
			type: 'years',
			startYear: 2010,
			endYear: 2012,
			roundOrder: 'consecutive'
		}
	});
	const years = await service.getTrekDetail(yearsId, owner);
	assert.equal(years.trek.startYear, 2010);
	assert.equal(years.trek.endYear, 2012);
	assert.equal(years.currentRound.year, 2010);
	assert.equal(years.rounds.length, 1);

	const namedId = await service.createTrek({
		name: 'Named',
		type: 'named',
		userId: owner,
		rounds: [{ name: 'Old round' }]
	});
	await service.updateTrek({
		trekId: namedId,
		userId: owner,
		name: 'Edited named',
		description: 'An exploration in two parts',
		configuration: {
			type: 'named',
			rounds: [
				{ name: 'Opening', description: 'Start here' },
				{ name: 'Closing', description: 'Finish here' }
			],
			roundOrder: 'consecutive'
		}
	});
	const named = await service.getTrekDetail(namedId, owner);
	assert.equal(named.trek.description, 'An exploration in two parts');
	assert.equal(named.currentRound.name, 'Opening');
	assert.equal(named.currentRound.description, 'Start here');
	assert.deepEqual(
		named.rounds.map((round) => round.name),
		['Opening', 'Closing']
	);
});

function textShape(value) {
	return [...value]
		.map((character) => {
			if (/\p{Lu}/u.test(character)) return 'U';
			if (/\p{Ll}/u.test(character)) return 'l';
			if (/\p{L}/u.test(character)) return 'a';
			if (/\p{N}/u.test(character)) return '0';
			return character;
		})
		.join('');
}

test('late joiners rate earlier albums without losing existing ratings', async () => {
	const { id, owner, invite, detail } = await curated(2);
	await rate(id, owner, detail.selections[0].id);
	const late = await user();
	await service.joinTrek(invite, late);
	let current = await service.getTrekDetail(id, late);
	assert.equal(current.currentRound.id, detail.currentRound.id);
	assert.equal(current.selections[0].ratingCount, 1);
	assert.equal(current.selections[0].myRating, null);
	assert.equal(current.progress.completedYears, 0);
	assert.equal(current.rounds.length, 2);
	await rate(id, late, current.selections[0].id);
	current = await service.getTrekDetail(id, owner);
	assert.equal(current.progress.completedYears, 1);
	await rate(id, owner, current.selections[0].id);
	await rate(id, late, current.selections[0].id);
	assert.equal(
		(await service.getTrekDetail(id, owner)).trek.status,
		'completed'
	);
});

test('removing a participant recomputes completion and ignores their ratings in progress', async () => {
	const { id, owner, invite, detail } = await curated(2);
	const friend = await user();
	const removed = await user();
	await service.joinTrek(invite, friend);
	await service.joinTrek(invite, removed);
	await rate(id, removed, detail.selections[0].id);
	await service.removeParticipant({
		trekId: id,
		ownerId: owner,
		participantId: removed
	});
	let current = await service.getTrekDetail(id, owner);
	assert.equal(current.progress.ratingCount, 0);
	assert.equal(current.progress.requiredRatingCount, 2);
	await rate(id, owner, current.selections[0].id);
	await service.removeParticipant({
		trekId: id,
		ownerId: owner,
		participantId: friend
	});
	current = await service.getTrekDetail(id, owner);
	assert.equal(current.progress.completedYears, 1);
	assert.equal(current.rounds.length, 2);
});

test('curated picks are immutable and membership and round ownership are enforced', async () => {
	const { id, owner, detail } = await curated(1);
	await assert.rejects(
		service.selectAlbum(id, owner, { albumName: 'Other', artistName: 'Artist' })
	);
	await assert.rejects(
		service.deleteOwnSelection({ trekId: id, userId: owner })
	);
	await assert.rejects(rate(id, await user(), detail.selections[0].id));
	await assert.rejects(rate(id, owner, detail.selections[0].id, NaN));
	const other = await curated(1);
	await assert.rejects(rate(id, owner, other.detail.selections[0].id));
	await assert.rejects(
		service.getConcludedAlbumRoundDetail({
			trekId: id,
			userId: owner,
			roundId: detail.currentRound.id
		})
	);
	await rate(id, owner, detail.selections[0].id);
	await assert.rejects(rate(id, owner, detail.selections[0].id));
	await service.deleteTrek({ trekId: id, userId: owner });
	assert.equal(
		(await pool.query('SELECT * FROM curated_album WHERE "trekId" = $1', [id]))
			.rowCount,
		0
	);
});

test('year-based Treks still select one album per participant and advance manually', async () => {
	const owner = await user();
	const friend = await user();
	const id = await service.createTrek({
		name: 'Year regression',
		userId: owner,
		startYear: 1990,
		endYear: 1991
	});
	let current = await service.getTrekDetail(id, owner);
	assert.equal(current.trek.type, 'years');
	assert.equal(current.currentRound.status, 'selecting');
	await service.joinTrek(current.trek.inviteCode, friend);
	for (const userId of [owner, friend])
		await service.selectAlbum(id, userId, {
			albumName: userId,
			artistName: 'Artist'
		});
	current = await service.getTrekDetail(id, owner);
	assert.equal(current.currentRound.status, 'rating');
	for (const selection of current.selections)
		for (const userId of [owner, friend]) await rate(id, userId, selection.id);
	current = await service.getTrekDetail(id, owner);
	assert.equal(current.currentRound, null);
	assert.equal(current.progress.canAdvance, true);
	assert.equal(current.rounds.length, 1);
	assert.equal(current.rankedYears.length, 1);
	assert.equal(current.rankedAlbums.length, 2);
	await service.advanceTrek(id, owner);
	assert.equal(
		(await service.getTrekDetail(id, owner)).currentRound.status,
		'selecting'
	);
});

test('consecutive Treks start rounds in year or curated-list order', async () => {
	const yearOwner = await user();
	const yearTrekId = await service.createTrek({
		name: 'Chronological years',
		userId: yearOwner,
		startYear: 1990,
		endYear: 1991,
		roundOrder: 'consecutive'
	});
	const yearDetail = await service.getTrekDetail(yearTrekId, yearOwner);
	assert.equal(yearDetail.currentRound.year, 1990);

	const albumOwner = await user();
	const albumTrekId = await service.createTrek({
		name: 'Ordered albums',
		userId: albumOwner,
		type: 'curated',
		roundOrder: 'consecutive',
		albums: [
			{ albumName: 'First', artistName: 'Artist' },
			{ albumName: 'Second', artistName: 'Artist' }
		]
	});
	let albumDetail = await service.getTrekDetail(albumTrekId, albumOwner);
	assert.equal(albumDetail.selections[0].albumName, 'First');
	await rate(albumTrekId, albumOwner, albumDetail.selections[0].id);
	albumDetail = await service.getTrekDetail(albumTrekId, albumOwner);
	assert.equal(albumDetail.selections[0].albumName, 'Second');
});

test('named rounds are pre-created and advance in list order', async () => {
	const owner = await user();
	const id = await service.createTrek({
		name: 'Themes',
		userId: owner,
		type: 'named',
		roundOrder: 'consecutive',
		rounds: [
			{ name: 'First theme', description: 'Opening round' },
			{ name: 'Second theme' }
		]
	});
	let detail = await service.getTrekDetail(id, owner);
	assert.equal(detail.rounds.length, 2);
	assert.equal(detail.currentRound.name, 'First theme');
	assert.equal(detail.currentRound.description, 'Opening round');
	assert.equal(detail.rounds[1].status, 'pending');
	await service.selectAlbum(id, owner, {
		albumName: 'First album',
		artistName: 'Artist'
	});
	detail = await service.getTrekDetail(id, owner);
	await rate(id, owner, detail.selections[0].id);
	detail = await service.getTrekDetail(id, owner);
	assert.equal(detail.currentRound, null);
	await service.advanceTrek(id, owner);
	detail = await service.getTrekDetail(id, owner);
	assert.equal(detail.currentRound.name, 'Second theme');
});

test('named album migration preserves picks, ratings and rankings', async () => {
	const trekId = 'legacy-named';
	const userId = 'legacy-owner';
	const detail = await service.getConcludedAlbumRoundDetail({
		trekId,
		userId,
		roundId: 'legacy-named-round'
	});
	assert.equal(detail.selections[0].id, 'legacy-named-pick');
	assert.equal(detail.summary.averageScore, '4.5');
	assert.equal(detail.summary.ratingCount, 1);
	assert.equal((await service.getRankedAlbumsForUser(userId))[0].rating, 45);
	assert.equal(await service.getAlbumCountForTrek(trekId), 1);
});

test('named aliases preserve picks and reuse ratings once per round and once in Trek stats', async () => {
	const owner = await user();
	const friend = await user();
	const id = await service.createTrek({
		name: 'Top albums',
		userId: owner,
		type: 'named',
		roundOrder: 'consecutive',
		rounds: [{ name: '#10' }, { name: '#4' }, { name: '#1' }]
	});
	let detail = await service.getTrekDetail(id, owner);
	await service.joinTrek(detail.trek.inviteCode, friend);

	const album = {
		albumName: 'Rainy Days',
		artistName: 'The Trees',
		externalUrl: 'https://example.com/albums/rainy-days?utm_source=one'
	};
	const alternate = {
		albumName: 'Rainy Days (Deluxe Edition)',
		artistName: 'The Trees',
		externalUrl: 'https://example.com/albums/rainy-days?utm_source=two'
	};

	const submitted = await Promise.all([
		service.selectAlbum(id, owner, album),
		service.selectAlbum(id, friend, alternate)
	]);
	const warning = submitted.find(Boolean);
	assert.equal(warning.matches.length, 1);
	assert.equal(warning.matches[0].reason, 'url');
	assert.equal(warning.matches[0].roundName, '#10');
	assert.equal('userId' in warning.matches[0], false);
	const [firstUser, duplicateUser] = submitted[0]
		? [friend, owner]
		: [owner, friend];
	detail = await service.getTrekDetail(id, duplicateUser);
	assert.equal(detail.progress.selectionCount, 1);
	assert.deepEqual(detail.selections, []);
	const search = (viewerId, query, addedById) =>
		service.searchAlbumPicks({
			viewerId,
			query,
			addedById,
			page: 1,
			limit: 20
		});
	assert.equal((await search(duplicateUser, 'rainy')).total, 0);
	assert.equal((await search(duplicateUser, '', firstUser)).total, 0);
	assert.deepEqual(
		await service.listAlbumSearchListeners(duplicateUser, id),
		[]
	);
	assert.equal((await search(firstUser, 'rainy')).total, 1);
	await service.selectAlbum(
		id,
		duplicateUser,
		submitted[0] ? album : alternate,
		{
			roundId: warning.roundId,
			duplicate: { kind: 'link', albumId: warning.matches[0].albumId }
		}
	);
	const first = await service.getTrekDetail(id, owner);
	assert.equal(first.progress.selectionCount, 2);
	assert.equal(first.progress.requiredRatingCount, 2);
	assert.equal(first.selections[0].userId, firstUser);
	assert.equal(first.selections[1].sharesRoundRating, true);
	assert.equal((await search(owner, 'rainy')).total, 1);
	assert.equal(
		(await search(owner, 'rainy', friend)).albums[0].albumName,
		alternate.albumName
	);
	assert.equal(
		(await search(owner, 'Rainy Days (Deluxe Edition)')).albums[0].albumName,
		'Rainy Days (Deluxe Edition)'
	);
	await Promise.all([
		rate(id, owner, first.selections[0].id, 50),
		rate(id, friend, first.selections[0].id, 30)
	]);
	const firstResult = await service.getConcludedAlbumRoundDetail({
		trekId: id,
		userId: owner,
		roundId: first.currentRound.id
	});
	assert.equal(firstResult.selections.length, 2);
	assert.deepEqual(firstResult.summary, {
		albumCount: 1,
		ratingCount: 2,
		averageScore: '4'
	});

	const late = await user();
	await service.joinTrek(first.trek.inviteCode, late);
	const second = await service.advanceTrek(id, owner);
	for (const userId of [owner, friend, late]) {
		const possible = await service.selectAlbum(id, userId, {
			albumName: 'Rainy Dyas',
			artistName: 'THE TREES'
		});
		assert.equal(
			possible.matches[0].reason,
			userId === owner ? 'typo' : 'metadata'
		);
		await service.selectAlbum(
			id,
			userId,
			{
				albumName: 'Rainy Dyas',
				artistName: 'THE TREES'
			},
			{
				roundId: second.id,
				duplicate: { kind: 'link', albumId: possible.matches[0].albumId }
			}
		);
	}
	detail = await service.getTrekDetail(id, owner);
	assert.equal(detail.progress.requiredRatingCount, 3);
	assert.equal(detail.progress.ratingCount, 2);
	assert.equal(detail.selections[0].myRating.isCarriedOver, true);
	assert.equal(detail.selections[0].myRating.scoreTenth, 50);
	assert.deepEqual(
		(await search(late, 'rainy', owner)).albums.map((album) => album.roundId),
		[second.id, first.currentRound.id]
	);
	await assert.rejects(
		rate(id, owner, detail.selections[0].id, 20),
		/earlier round/
	);
	await rate(id, late, detail.selections[0].id, 40);
	assert.equal((await service.getTrekDetail(id, owner)).currentRound, null);
	assert.deepEqual(
		(
			await service.getConcludedAlbumRoundDetail({
				trekId: id,
				userId: owner,
				roundId: first.currentRound.id
			})
		).summary,
		firstResult.summary
	);
	assert.deepEqual(
		(
			await service.getConcludedAlbumRoundDetail({
				trekId: id,
				userId: owner,
				roundId: second.id
			})
		).summary,
		{ albumCount: 1, ratingCount: 3, averageScore: '4' }
	);
	assert.equal((await search(owner, 'rainy')).total, 2);
	assert.deepEqual(
		(await search(owner, 'rainy', late)).albums.map((album) => album.roundId),
		[second.id]
	);
	assert.equal(await service.getAlbumCountForTrek(id), 1);
	assert.equal(await service.getAlbumCountForUser(owner, id), 1);
	assert.equal((await service.getRankedAlbumsForTrek(id)).length, 1);
	assert.equal((await service.getRankedAlbumsForUser(owner)).length, 1);
	assert.equal((await service.getPersonalStats(owner)).ratedAlbums, 1);

	const final = await service.advanceTrek(id, owner);
	for (const userId of [owner, friend, late]) {
		const possible = await service.selectAlbum(id, userId, album);
		await service.selectAlbum(id, userId, album, {
			roundId: final.id,
			duplicate: { kind: 'link', albumId: possible.matches[0].albumId }
		});
	}
	assert.equal(
		(await service.getTrekDetail(id, owner)).trek.status,
		'completed'
	);
});

test('named picks can stay separate and survive deletion of the first matching pick', async () => {
	const owner = await user();
	const alias = await user();
	const separate = await user();
	const id = await service.createTrek({
		name: 'Edit picks',
		userId: owner,
		type: 'named',
		rounds: [{ name: '#1' }]
	});
	const { trek, currentRound } = await service.getTrekDetail(id, owner);
	await service.joinTrek(trek.inviteCode, alias);
	await service.joinTrek(trek.inviteCode, separate);
	const album = { albumName: '21', artistName: 'Adele' };
	await service.selectAlbum(id, owner, album);
	const { matches } = await service.selectAlbum(id, alias, album);
	await service.selectAlbum(id, alias, album, {
		duplicate: { kind: 'link', albumId: matches[0].albumId }
	});
	await service.deleteOwnSelection({ trekId: id, userId: owner });
	const possible = await service.selectAlbum(id, separate, album);
	assert.equal(possible.matches[0].albumId, matches[0].albumId);
	await service.selectAlbum(id, separate, album, {
		duplicate: { kind: 'separate' }
	});
	// A one-character difference should not fuzzy-match these album titles.
	assert.equal(
		await service.selectAlbum(id, owner, { ...album, albumName: '25' }),
		undefined
	);
	const detail = await service.getTrekDetail(id, owner);
	assert.equal(detail.progress.requiredRatingCount, 9);
	assert.equal(
		new Set(detail.selections.map(({ albumId }) => albumId)).size,
		3
	);
	for (const selection of detail.selections) {
		for (const userId of [owner, alias, separate]) {
			await rate(id, userId, selection.id);
		}
	}
	assert.equal(
		(
			await service.getConcludedAlbumRoundDetail({
				trekId: id,
				userId: owner,
				roundId: currentRound.id
			})
		).summary.albumCount,
		3
	);
});

test('a returning participant reuses earlier ratings and does not leave completed rounds open', async () => {
	const { id, owner, invite, detail } = await curated(3);
	const friend = await user();
	await service.joinTrek(invite, friend);
	await rate(id, owner, detail.selections[0].id);
	await rate(id, friend, detail.selections[0].id);
	await service.removeParticipant({
		trekId: id,
		ownerId: owner,
		participantId: friend
	});
	await service.joinTrek(invite, friend);
	const current = await service.getTrekDetail(id, friend);
	assert.equal(current.progress.completedYears, 1);
	assert.equal(current.currentRound.position, 2);
	assert.equal(current.rounds.length, 2);
});
