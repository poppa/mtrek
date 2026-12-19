import { parseCuratedAlbums, type AlbumInput } from '$lib/curated-albums';
import { parseNamedRounds } from '$lib/named-rounds';
export type { AlbumInput } from '$lib/curated-albums';
import { rankByScore } from '$lib/ranking';
import { RatingScale } from '$lib/rating';
import type { SimpleAlbum } from '$lib/dbtypes';
import { findAlbumMatches } from '$lib/server/album-matching';
import { db } from '$lib/server/db';
import { pageNav } from '$lib/utils';
import {
	albumSelections,
	curatedAlbums,
	namedTrekAlbums,
	ratings,
	trekParticipants,
	trekRounds,
	treks,
	users,
	type RoundStatus
} from '$lib/server/db/schema';
import { error } from '@sveltejs/kit';
import {
	and,
	asc,
	count,
	countDistinct,
	desc,
	eq,
	inArray,
	isNotNull,
	lte,
	ne,
	notExists,
	or,
	sql
} from 'drizzle-orm';

type Trek = typeof treks.$inferSelect;
type TrekRound = typeof trekRounds.$inferSelect;
type TrekTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type DatabaseReader = typeof db | TrekTransaction;

const selectionAlbumId = sql<string>`coalesce(${albumSelections.namedAlbumId}, ${albumSelections.id})`;
const ratingAlbumId = sql<string>`coalesce(${ratings.namedAlbumId}, ${ratings.selectionId})`;
const selectionMetadata = {
	spotifyAlbumId: albumSelections.spotifyAlbumId,
	albumName: albumSelections.albumName,
	artistName: albumSelections.artistName,
	releaseDate: albumSelections.releaseDate,
	imageUrl: albumSelections.imageUrl,
	externalUrl: albumSelections.externalUrl
};

const DASHBOARD_TOP_ARTIST_LIMIT = 5;

export function getLastConcludedYear(referenceDate = new Date()) {
	return referenceDate.getFullYear() - 1;
}

export function parseBoundedYear(
	value: FormDataEntryValue | null,
	fieldName: string
) {
	const parsed = Number(value);

	if (!Number.isInteger(parsed)) {
		throw new Error(`${fieldName} must be a whole year.`);
	}

	return parsed;
}

/** Parse a required Rating into integer tenths, accepting scores from zero to five. */
export function parseScoreTenth(value: FormDataEntryValue | null) {
	if (typeof value !== 'string' || value.trim() === '') {
		throw new Error('Enter a Rating between 0 and 5.');
	}
	const parsed = Number(value);

	if (
		!Number.isFinite(parsed) ||
		parsed < RatingScale.minimum ||
		parsed > RatingScale.maximum
	) {
		throw new Error('Rating must be between 0 and 5.');
	}

	const scoreTenth = Math.round(parsed * RatingScale.tenthsPerPoint);

	if (Math.abs(scoreTenth / RatingScale.tenthsPerPoint - parsed) > 0.001) {
		throw new Error('Rating can use at most one decimal place.');
	}

	return scoreTenth;
}

/** Format a stored score or an aggregate score, retaining one decimal when needed. */
export function formatScore(scoreTenth: number | null | undefined) {
	if (scoreTenth === null || scoreTenth === undefined) return null;

	return (scoreTenth / RatingScale.tenthsPerPoint).toFixed(
		scoreTenth % RatingScale.tenthsPerPoint === 0 ? 0 : 1
	);
}

export function validateTrekYears(startYear: number, endYear: number) {
	const lastConcludedYear = getLastConcludedYear();

	if (startYear < 1900) {
		throw new Error('Start year must be 1900 or later.');
	}

	if (endYear > lastConcludedYear) {
		throw new Error(`End year must be ${lastConcludedYear} or earlier.`);
	}

	if (startYear > endYear) {
		throw new Error('Start year must be before or equal to end year.');
	}
}

export function validateAlbumInput(input: AlbumInput) {
	if (!input.albumName.trim()) {
		throw new Error('Album name is required.');
	}

	if (!input.artistName.trim()) {
		throw new Error('Artist name is required.');
	}
}

export function getProviderName(user: {
	name: string | null;
	email: string | null;
}) {
	return user.name ?? user.email ?? 'Unknown listener';
}

/** List a listener's joined Treks with progress for the dashboard. */
export async function listTreksForUser(userId: string) {
	const rows = await db
		.select({
			trek: treks,
			role: trekParticipants.role
		})
		.from(trekParticipants)
		.innerJoin(treks, eq(trekParticipants.trekId, treks.id))
		.where(eq(trekParticipants.userId, userId))
		.orderBy(desc(treks.createdAt));

	return Promise.all(
		rows.map(async ({ trek, role }) => {
			if (trek.type === 'public') {
				const [albums, participantCount] = await Promise.all([
					getPublicTrekAlbums(trek.id, userId),
					getParticipantCount(trek.id)
				]);
				const { currentPickId, ratedCount } = getPublicProgress(albums);
				return {
					...trek,
					status:
						currentPickId === null
							? ('completed' as const)
							: ('active' as const),
					role,
					participantCount,
					currentRoundLabel:
						albums.find(({ id }) => id === currentPickId)?.albumName ?? null,
					completedRoundCount: ratedCount,
					totalRoundCount: albums.length
				};
			}
			const [rounds, participantCount] = await Promise.all([
				getRounds(trek.id),
				getParticipantCount(trek.id)
			]);
			const activeRound = rounds.find(isActiveRound) ?? null;
			const completedYears = rounds.filter(
				(round) => round.status === 'completed'
			).length;
			const totalYears = await getTrekRoundCount(trek, rounds);

			return {
				...trek,
				role,
				participantCount,
				currentRoundLabel: activeRound?.name ?? activeRound?.year ?? null,
				completedRoundCount: completedYears,
				totalRoundCount: totalYears
			};
		})
	);
}

/** Lists the listener's Trek choices for album search. */
export async function listAlbumSearchTreks(viewerId: string) {
	return db
		.select({ id: treks.id, name: treks.name })
		.from(trekParticipants)
		.innerJoin(treks, eq(treks.id, trekParticipants.trekId))
		.where(eq(trekParticipants.userId, viewerId))
		.orderBy(asc(treks.name), asc(treks.id));
}

function getAlbumSearchScope(viewerId: string, trekId?: string) {
	return db
		.select({
			id: albumSelections.id,
			albumId: selectionAlbumId.as('album_id'),
			addedById: albumSelections.userId,
			albumName: albumSelections.albumName,
			artistName: albumSelections.artistName,
			imageUrl: albumSelections.imageUrl,
			createdAt: albumSelections.createdAt,
			trekId: trekRounds.trekId,
			trekName: sql<string>`${treks.name}`.as('trek_name'),
			trekType: treks.type,
			roundId: albumSelections.roundId,
			roundYear: trekRounds.year,
			roundName: trekRounds.name,
			roundPosition: trekRounds.position,
			roundStatus: trekRounds.status
		})
		.from(albumSelections)
		.innerJoin(trekRounds, eq(trekRounds.id, albumSelections.roundId))
		.innerJoin(treks, eq(treks.id, trekRounds.trekId))
		.innerJoin(
			trekParticipants,
			and(
				eq(trekParticipants.trekId, treks.id),
				eq(trekParticipants.userId, viewerId)
			)
		)
		.where(
			and(
				trekId ? eq(trekRounds.trekId, trekId) : undefined,
				or(
					eq(treks.type, 'public'),
					inArray(trekRounds.status, ['rating', 'completed']),
					and(
						eq(trekRounds.status, 'selecting'),
						or(ne(treks.type, 'named'), eq(albumSelections.userId, viewerId))
					)
				)
			)
		)
		.as('visible_picks');
}

/** Lists listeners credited with visible album picks in the selected Trek scope. */
export async function listAlbumSearchListeners(
	viewerId: string,
	trekId?: string
) {
	const picks = getAlbumSearchScope(viewerId, trekId);
	const listeners = await db
		.selectDistinct({ id: users.id, name: users.name, email: users.email })
		.from(picks)
		.innerJoin(users, eq(users.id, picks.addedById))
		.orderBy(asc(users.name), asc(users.email), asc(users.id));

	return listeners.map(({ id, name, email }) => ({
		id,
		name: getProviderName({ name, email })
	}));
}

/** Finds visible album picks in a listener's Treks, grouped by album within each round. */
export async function searchAlbumPicks({
	viewerId,
	query,
	trekId,
	addedById,
	page,
	limit
}: {
	viewerId: string;
	query: string;
	trekId?: string;
	addedById?: string;
	page: number;
	limit: number;
}) {
	const searchText = query.trim();
	if (!searchText && !trekId && !addedById) {
		return { albums: [], total: 0, hasCriteria: false, navigation: undefined };
	}

	const picks = getAlbumSearchScope(viewerId, trekId);
	const termMatches = searchText
		.split(/\s+/)
		.filter(Boolean)
		.map((term) =>
			or(
				sql`strpos(lower(${picks.albumName}), lower(${term})) > 0`,
				sql`strpos(lower(${picks.artistName}), lower(${term})) > 0`
			)
		);
	const exactMatch = searchText
		? sql<number>`case when lower(${picks.albumName}) = lower(${searchText})
			or lower(${picks.artistName}) = lower(${searchText}) then 1 else 0 end`
		: sql<number>`0::integer`;
	const matches = db
		.selectDistinctOn([picks.roundId, picks.albumId], {
			id: picks.id,
			albumName: picks.albumName,
			artistName: picks.artistName,
			imageUrl: picks.imageUrl,
			createdAt: picks.createdAt,
			trekId: picks.trekId,
			trekName: picks.trekName,
			trekType: picks.trekType,
			roundId: picks.roundId,
			roundYear: picks.roundYear,
			roundName: picks.roundName,
			roundPosition: picks.roundPosition,
			roundStatus: picks.roundStatus,
			exactMatch: exactMatch.as('exact_match')
		})
		.from(picks)
		.where(
			and(
				addedById ? eq(picks.addedById, addedById) : undefined,
				...termMatches
			)
		)
		.orderBy(
			asc(picks.roundId),
			asc(picks.albumId),
			desc(exactMatch),
			desc(picks.createdAt),
			asc(picks.id)
		)
		.as('matching_picks');

	const [{ total }] = await db.select({ total: count() }).from(matches);
	if (total === 0) {
		return { albums: [], total, hasCriteria: true, navigation: undefined };
	}

	const navigation = pageNav({
		page: Number.isSafeInteger(page) ? page : 1,
		limit,
		total
	});
	const albums = await db
		.select({
			id: matches.id,
			albumName: matches.albumName,
			artistName: matches.artistName,
			imageUrl: matches.imageUrl,
			trekId: matches.trekId,
			trekName: matches.trekName,
			trekType: matches.trekType,
			roundId: matches.roundId,
			roundYear: matches.roundYear,
			roundName: matches.roundName,
			roundPosition: matches.roundPosition,
			roundStatus: matches.roundStatus
		})
		.from(matches)
		.orderBy(desc(matches.exactMatch), desc(matches.createdAt), asc(matches.id))
		.limit(limit)
		.offset(navigation.current?.offset ?? 0);
	return {
		albums,
		total,
		hasCriteria: true,
		navigation
	};
}

/**
 * Returns a listener's dashboard totals and rating trends.
 *
 * The community average only includes albums the listener has rated, keeping
 * the comparison relevant to their own listening history.
 */
export async function getPersonalStats(userId: string) {
	const userSelectionIds = db
		.select({ id: ratings.selectionId })
		.from(ratings)
		.where(eq(ratings.userId, userId));
	const userNamedAlbumIds = db
		.select({ id: ratings.namedAlbumId })
		.from(ratings)
		.where(eq(ratings.userId, userId));
	const averageScoreTenth = sql<string | null>`avg(${ratings.scoreTenth})`;
	const album = getRatedAlbumPick();
	const normalizedArtistName = sql<string>`lower(trim(${album.artistName}))`;
	const artistAlbumCount = count();
	const unratedPublicPicks = db
		.select({ id: albumSelections.id })
		.from(trekRounds)
		.innerJoin(albumSelections, eq(trekRounds.id, albumSelections.roundId))
		.where(
			and(
				eq(trekRounds.trekId, treks.id),
				notExists(
					db
						.select({ id: ratings.id })
						.from(ratings)
						.where(
							and(
								eq(ratings.selectionId, albumSelections.id),
								eq(ratings.userId, userId)
							)
						)
				)
			)
		);

	const [
		completedTrekRows,
		personalRatingRows,
		communityRatingRows,
		topArtists
	] = await Promise.all([
		db
			.select({ count: count() })
			.from(trekParticipants)
			.innerJoin(treks, eq(trekParticipants.trekId, treks.id))
			.where(
				and(
					eq(trekParticipants.userId, userId),
					or(
						and(ne(treks.type, 'public'), eq(treks.status, 'completed')),
						and(eq(treks.type, 'public'), notExists(unratedPublicPicks))
					)
				)
			),
		db
			.select({
				count: count(),
				averageScoreTenth
			})
			.from(ratings)
			.where(eq(ratings.userId, userId)),
		db
			.select({ averageScoreTenth })
			.from(ratings)
			.where(
				or(
					inArray(ratings.selectionId, userSelectionIds),
					inArray(ratings.namedAlbumId, userNamedAlbumIds)
				)
			),
		db
			.select({
				artistName: sql<string>`min(${album.artistName})`,
				albumCount: artistAlbumCount
			})
			.from(ratings)
			.innerJoinLateral(album, sql`true`)
			.where(eq(ratings.userId, userId))
			.groupBy(normalizedArtistName)
			.orderBy(desc(artistAlbumCount), asc(normalizedArtistName))
			.limit(DASHBOARD_TOP_ARTIST_LIMIT)
	]);

	const personalAverageScoreTenth = parseNullableNumber(
		personalRatingRows[0]?.averageScoreTenth
	);
	const communityAverageScoreTenth = parseNullableNumber(
		communityRatingRows[0]?.averageScoreTenth
	);

	return {
		completedTreks: completedTrekRows[0]?.count ?? 0,
		ratedAlbums: personalRatingRows[0]?.count ?? 0,
		averageRating: formatScore(personalAverageScoreTenth),
		communityAverageRating: formatScore(communityAverageScoreTenth),
		ratingDifference:
			personalAverageScoreTenth !== null && communityAverageScoreTenth !== null
				? (personalAverageScoreTenth - communityAverageScoreTenth) / 10
				: null,
		topArtists
	};
}

function parseNullableNumber(value: string | null | undefined) {
	if (value === null || value === undefined) {
		return null;
	}

	return Number(value);
}

/** Create a Trek, starting its first shared Round or publishing its full Public Trek lineup. */
export async function createTrek(
	input: {
		name: string;
		description?: string | null;
		userId: string;
		roundOrder?: 'random' | 'consecutive';
	} & (
		| { type?: 'years'; startYear: number; endYear: number }
		| { type: 'curated'; albums: unknown; secret?: boolean }
		| { type: 'public'; albums: unknown }
		| { type: 'named'; rounds: unknown }
	)
) {
	const name = input.name.trim();
	if (!name) throw new Error('Trek name is required.');
	const type = input.type ?? 'years';
	let albums: AlbumInput[] = [];
	let namedRounds: ReturnType<typeof parseNamedRounds> = [];
	let startYear: number | null = null;
	let endYear: number | null = null;
	let secret = false;

	switch (input.type) {
		case undefined:
		case 'years':
			startYear = input.startYear;
			endYear = input.endYear;
			validateTrekYears(startYear, endYear);
			break;
		case 'curated':
			albums = parseCuratedAlbums(input.albums);
			secret = Boolean(input.secret);
			break;
		case 'public':
			albums = parseCuratedAlbums(input.albums);
			break;
		case 'named':
			namedRounds = parseNamedRounds(input.rounds);
			break;
	}
	const trekId = crypto.randomUUID();
	await db.transaction(async (tx) => {
		const [trek] = await tx
			.insert(treks)
			.values({
				id: trekId,
				name,
				description: input.description?.trim() || null,
				type,
				startYear,
				endYear,
				secret,
				roundOrder:
					type === 'public' ? 'consecutive' : (input.roundOrder ?? 'random'),
				inviteCode: generateInviteCode(),
				createdBy: input.userId
			})
			.returning();
		if (type !== 'public') {
			await tx
				.insert(trekParticipants)
				.values({ trekId, userId: input.userId, role: 'owner' });
		}
		switch (type) {
			case 'years':
				break;
			case 'curated':
			case 'public': {
				const lineup = await tx
					.insert(curatedAlbums)
					.values(
						albums.map((album, index) => ({
							...album,
							trekId,
							position: index + 1
						}))
					)
					.returning({
						id: curatedAlbums.id,
						position: curatedAlbums.position
					});
				if (type === 'public') {
					const rounds = await tx
						.insert(trekRounds)
						.values(
							lineup.map(({ id, position }) => ({
								trekId,
								position,
								curatedAlbumId: id,
								status: 'pending' as const
							}))
						)
						.returning({ id: trekRounds.id, position: trekRounds.position });
					await tx.insert(albumSelections).values(
						rounds.map(({ id, position }) => ({
							...albums[position - 1],
							roundId: id,
							userId: input.userId
						}))
					);
				} else {
					await advanceCuratedRound(tx, trek);
				}
				break;
			}
			case 'named':
				await tx.insert(trekRounds).values(
					namedRounds.map((round, index) => ({
						trekId,
						position: index + 1,
						name: round.name,
						description: round.description ?? null,
						status: 'pending' as const
					}))
				);
				break;
		}
	});
	switch (type) {
		case 'years':
		case 'named':
			await startNextRound(trekId);
			break;
		case 'curated':
		case 'public':
			break;
	}
	return trekId;
}

/** Browse published Public Treks newest first, optionally filtering titles or limiting the result. */
export function listPublicTreks(query: string, limit?: number) {
	const title = query.trim();
	const published = db
		.select({ id: treks.id, name: treks.name, description: treks.description })
		.from(treks)
		.where(
			and(
				eq(treks.type, 'public'),
				title
					? sql`strpos(lower(${treks.name}), lower(${title})) > 0`
					: undefined
			)
		)
		.orderBy(desc(treks.createdAt), asc(treks.id));
	return limit === undefined ? published : published.limit(limit);
}

/** Read the published lineup and the viewer's own participation in a Public Trek. */
export async function getPublicTrekDetail(trekId: string, viewerId?: string) {
	const trek = await getTrek(trekId);
	if (trek?.type !== 'public') {
		throw error(404, 'Public Trek not found.');
	}
	const member = viewerId ? await getMembership(trekId, viewerId) : null;
	const isCurator = viewerId === trek.createdBy;
	const [albums, rankings, participantCount] = await Promise.all([
		getPublicTrekAlbums(trekId, member?.userId),
		getPublicRankings(trekId),
		isCurator ? getParticipantCount(trekId) : 0
	]);
	return {
		trek: { id: trek.id, name: trek.name, description: trek.description },
		albums: albums.map((album) => ({
			...album,
			displayScore: formatScore(album.rating?.scoreTenth)
		})),
		rankings,
		isCurator,
		canDelete: isCurator && participantCount === 0,
		progress: member ? getPublicProgress(albums) : null
	};
}

/** Aggregate only the album data and counts that can appear in the public preview. */
async function getPublicRankings(trekId: string) {
	const rows = await db
		.select({
			id: albumSelections.id,
			...selectionMetadata,
			ratingCount: count(ratings.id),
			averageScoreTenth: sql<number>`avg(${ratings.scoreTenth})`.mapWith(Number)
		})
		.from(trekRounds)
		.innerJoin(albumSelections, eq(trekRounds.id, albumSelections.roundId))
		.innerJoin(ratings, eq(ratings.selectionId, albumSelections.id))
		.where(eq(trekRounds.trekId, trekId))
		.groupBy(albumSelections.id);
	return rankByScore(
		rows.sort(compareRankedAlbums),
		(album) => album.averageScoreTenth
	).map((album) => ({
		...album,
		averageScore: formatScore(album.averageScoreTenth)
	}));
}

/** Load the shared picks in published order, with only the viewer's own Ratings. */
function getPublicTrekAlbums(
	trekId: string,
	listenerId?: string,
	reader: DatabaseReader = db
) {
	return reader
		.select({
			id: albumSelections.id,
			position: trekRounds.position,
			...selectionMetadata,
			rating: { scoreTenth: ratings.scoreTenth, note: ratings.note }
		})
		.from(trekRounds)
		.innerJoin(albumSelections, eq(trekRounds.id, albumSelections.roundId))
		.leftJoin(
			ratings,
			listenerId
				? and(
						eq(ratings.selectionId, albumSelections.id),
						eq(ratings.userId, listenerId)
					)
				: sql`false`
		)
		.where(eq(trekRounds.trekId, trekId))
		.orderBy(asc(trekRounds.position));
}

/** Derive a listener's progress from the shared picks they have rated. */
function getPublicProgress(
	albums: Awaited<ReturnType<typeof getPublicTrekAlbums>>
) {
	return {
		ratedCount: albums.filter((album) => album.rating !== null).length,
		currentPickId: albums.find((album) => album.rating === null)?.id ?? null
	};
}

/** Join a published Trek without affecting another listener's progress. */
export async function joinPublicTrek(trekId: string, userId: string) {
	await db.transaction(async (tx) => {
		const trek = await lockTrek(tx, trekId);
		if (trek.type !== 'public') {
			throw error(404, 'Public Trek not found.');
		}
		await tx
			.insert(trekParticipants)
			.values({ trekId, userId })
			.onConflictDoNothing();
	});
}

/** Look up a shared listening group's invite. Public Treks use their details URL. */
export async function getTrekByInviteCode(inviteCode: string) {
	const rows = await db
		.select()
		.from(treks)
		.where(and(eq(treks.inviteCode, inviteCode), ne(treks.type, 'public')))
		.limit(1);

	return rows[0] ?? null;
}

export async function joinTrek(inviteCode: string, userId: string) {
	const trek = await getTrekByInviteCode(inviteCode);

	if (!trek) {
		throw error(404, 'Invite not found.');
	}

	switch (trek.type) {
		case 'public':
			throw error(404, 'Invite not found.');
		case 'curated':
			return db.transaction(async (tx) => {
				const locked = await lockCuratedTrek(tx, trek.id);
				const [member] = await tx
					.select()
					.from(trekParticipants)
					.where(
						and(
							eq(trekParticipants.trekId, trek.id),
							eq(trekParticipants.userId, userId)
						)
					);
				if (member) return trek.id;
				if (locked.status === 'completed')
					throw error(409, 'This trek has already completed.');
				await tx
					.insert(trekParticipants)
					.values({ trekId: trek.id, userId, role: 'participant' });
				// Every participant must rate every drawn album, including earlier rounds.
				await tx
					.update(trekRounds)
					.set({ status: 'rating', completedAt: null })
					.where(eq(trekRounds.trekId, trek.id));
				await refreshCuratedRounds(tx, locked);
				return trek.id;
			});
		case 'named':
			return db.transaction(async (tx) => {
				const locked = await lockTrek(tx, trek.id);
				if (await getMembership(trek.id, userId, tx)) {
					return trek.id;
				}
				if (locked.status === 'completed') {
					throw error(409, 'This trek has already completed.');
				}
				const round = await getActiveRound(trek.id, tx);
				if (round?.status === 'rating') {
					throw error(
						409,
						'New participants can join after the current round wraps.'
					);
				}
				await tx
					.insert(trekParticipants)
					.values({ trekId: trek.id, userId, role: 'participant' });
				return trek.id;
			});
		case 'years':
			break;
	}

	const existingMembership = await getMembership(trek.id, userId);

	if (existingMembership) {
		return trek.id;
	}

	if (trek.status === 'completed') {
		throw error(409, 'This trek has already completed.');
	}

	const activeRound = await getActiveRound(trek.id);

	if (activeRound && activeRound.status !== 'selecting') {
		throw error(409, 'New participants can join after the current year wraps.');
	}

	await db
		.insert(trekParticipants)
		.values({
			trekId: trek.id,
			userId,
			role: 'participant'
		})
		.onConflictDoNothing();

	return trek.id;
}

export async function getSimpleTrekDetail(trekId: string, userId: string) {
	const trek = await getTrek(trekId);

	if (!trek || trek.type === 'public') {
		throw error(404, 'Trek not found.');
	}

	const membership = await getMembership(trekId, userId);

	if (!membership) {
		throw error(403, 'You need to join this trek first.');
	}

	return trek;
}

export async function getTrekDetail(trekId: string, userId: string) {
	const trek = await getTrek(trekId);

	if (!trek || trek.type === 'public') {
		throw error(404, 'Trek not found.');
	}

	const membership = await getMembership(trekId, userId);

	if (!membership) {
		throw error(403, 'You need to join this trek first.');
	}

	const participants = (
		await db
			.select({
				userId: users.id,
				name: users.name,
				email: users.email,
				image: users.image,
				role: trekParticipants.role,
				joinedAt: trekParticipants.joinedAt
			})
			.from(trekParticipants)
			.innerJoin(users, eq(trekParticipants.userId, users.id))
			.where(eq(trekParticipants.trekId, trekId))
			.orderBy(asc(trekParticipants.joinedAt))
	).map((participant) => ({
		...participant,
		displayName: getProviderName(participant)
	}));

	const rounds = await getRounds(trekId);
	const currentRound = rounds.find(isActiveRound) ?? null;
	const pickingNamedAlbums =
		trek.type === 'named' && currentRound?.status === 'selecting';
	const selections = currentRound
		? await getSelectionsForRound(
				currentRound.id,
				userId,
				getRatingParticipantIds(trek, participants),
				pickingNamedAlbums
			)
		: [];
	const completedYears = rounds.filter(
		(round) => round.status === 'completed'
	).length;
	const curatedList = await getCuratedListForTrek(
		trek,
		membership.role === 'owner',
		rounds
	);
	const remainingYears = getRemainingYears(trek, rounds);
	const rankedYears =
		completedYears > 0 ? await getRankedConcludedYearsForTrek(trekId) : [];
	const rankedAlbums =
		completedYears > 0 ? await getRankedAlbumsForTrek(trekId) : [];
	const rankedYearsCount = await getRankedConcludedYearsCountForTrek(trekId);
	const rankedAlbumsCount = await getAlbumCountForTrek(trekId);
	const distinctAlbums = selections.filter(
		(selection) => !selection.sharesRoundRating
	);
	const mySelection =
		selections.find((selection) => selection.userId === userId) ?? null;

	return {
		trek,
		membership,
		participants,
		curatedAlbums: curatedList,
		rounds: getDisplayRounds(trek, rounds),
		rankedYears,
		rankedYearsCount,
		rankedAlbums,
		rankedAlbumsCount,
		currentRound,
		selections: pickingNamedAlbums
			? selections.filter((selection) => selection.userId === userId)
			: selections,
		mySelection,
		progress: {
			participantCount: participants.length,
			selectionCount: selections.length,
			completedYears,
			totalYears: getTrekRoundCountFromData(trek, rounds, curatedList.length),
			remainingYears: getRemainingRoundCount(
				trek,
				rounds,
				curatedList.length,
				completedYears,
				remainingYears.length
			),
			requiredRatingCount: currentRound
				? participants.length * distinctAlbums.length
				: 0,
			ratingCount: distinctAlbums.reduce(
				(sum, selection) => sum + selection.ratingCount,
				0
			),
			selectionsLocked: distinctAlbums.some(
				(selection) => selection.hasRatingFromRound
			),
			canAdvance: !currentRound && trek.status === 'active'
		}
	};
}

export async function getConcludedYearDetail(input: {
	trekId: string;
	userId: string;
	year: number;
}) {
	const trek = await getTrek(input.trekId);

	if (!trek) {
		throw error(404, 'Trek not found.');
	}
	switch (trek.type) {
		case 'years':
			break;
		case 'curated':
		case 'named':
		case 'public':
			throw error(404, 'Trek not found.');
	}

	await assertMember(input.trekId, input.userId);

	const round =
		(
			await db
				.select()
				.from(trekRounds)
				.where(
					and(
						eq(trekRounds.trekId, input.trekId),
						eq(trekRounds.year, input.year),
						eq(trekRounds.status, 'completed')
					)
				)
				.limit(1)
		)[0] ?? null;

	if (!round) {
		throw error(404, 'Concluded year not found.');
	}

	const selections = await getSelectionsForConcludedRound(round);
	const scoreValues = selections.flatMap((selection) =>
		selection.ratings.map((rating) => rating.scoreTenth)
	);
	const scoreTotal = scoreValues.reduce((sum, score) => sum + score, 0);

	return {
		trek,
		round,
		selections,
		summary: {
			albumCount: selections.length,
			ratingCount: scoreValues.length,
			averageScore:
				scoreValues.length > 0
					? formatScore(scoreTotal / scoreValues.length)
					: null
		}
	};
}

type TrekConfiguration =
	| {
			type: 'years';
			startYear: number;
			endYear: number;
			roundOrder: 'random' | 'consecutive';
	  }
	| {
			type: 'curated';
			albums: unknown;
			secret: boolean;
			roundOrder: 'random' | 'consecutive';
	  }
	| {
			type: 'named';
			rounds: unknown;
			roundOrder: 'random' | 'consecutive';
	  };

/** Load the settings a Trek's owner can edit. */
export async function getTrekEditData(trekId: string, userId: string) {
	const trek = await getTrek(trekId);
	if (!trek) throw error(404, 'Trek not found.');
	if (trek.type === 'public') {
		assertCurator(trek, userId);
		return { trek, canEditStructure: false, albums: [], rounds: [] };
	}
	await assertOwner(trekId, userId);
	const [participantCount, rounds, albums] = await Promise.all([
		getParticipantCount(trekId),
		getRounds(trekId),
		trek.type === 'curated' ? getCuratedAlbums(trekId) : []
	]);

	return {
		trek,
		canEditStructure: participantCount === 1,
		albums,
		rounds: rounds.map((round) => ({
			name: round.name ?? '',
			description: round.description
		}))
	};
}

/** Update a Trek's details and apply any allowed changes to its structure. */
export async function updateTrek(input: {
	trekId: string;
	userId: string;
	name: string;
	description?: string | null;
	configuration?: TrekConfiguration;
}) {
	const name = input.name.trim();
	if (!name) {
		throw new Error('Trek title is required.');
	}
	const details = {
		name,
		description:
			input.description === undefined
				? undefined
				: input.description?.trim() || null
	};

	return db.transaction(async (tx) => {
		const [trek] = await tx
			.select()
			.from(treks)
			.where(eq(treks.id, input.trekId))
			.for('update');
		if (!trek) throw error(404, 'Trek not found.');
		if (trek.type === 'public') {
			assertCurator(trek, input.userId);
			if (input.configuration) {
				throw error(409, 'The published album lineup is fixed.');
			}
			await tx.update(treks).set(details).where(eq(treks.id, trek.id));
			return { structureUpdated: false };
		}
		const [membership] = await tx
			.select()
			.from(trekParticipants)
			.where(
				and(
					eq(trekParticipants.trekId, input.trekId),
					eq(trekParticipants.userId, input.userId)
				)
			);
		if (membership?.role !== 'owner') {
			throw error(403, 'Only the trek owner can do that.');
		}
		const [{ value: participantCount }] = await tx
			.select({ value: count() })
			.from(trekParticipants)
			.where(eq(trekParticipants.trekId, input.trekId));

		if (!input.configuration || participantCount > 1) {
			await tx.update(treks).set(details).where(eq(treks.id, input.trekId));
			return { structureUpdated: false };
		}
		if (input.configuration.type !== trek.type) {
			throw new Error('The trek type cannot be changed.');
		}
		if (
			input.configuration.roundOrder !== 'random' &&
			input.configuration.roundOrder !== 'consecutive'
		) {
			throw new Error('Invalid round order.');
		}

		let albums: AlbumInput[] = [];
		let namedRounds: ReturnType<typeof parseNamedRounds> = [];
		let startYear: number | null = null;
		let endYear: number | null = null;
		let secret = false;
		let structureChanged = trek.roundOrder !== input.configuration.roundOrder;
		switch (input.configuration.type) {
			case 'years':
				startYear = input.configuration.startYear;
				endYear = input.configuration.endYear;
				validateTrekYears(startYear, endYear);
				structureChanged ||=
					trek.startYear !== startYear || trek.endYear !== endYear;
				break;
			case 'curated': {
				albums = parseCuratedAlbums(input.configuration.albums);
				secret = input.configuration.secret;
				const existingAlbums = await tx
					.select()
					.from(curatedAlbums)
					.where(eq(curatedAlbums.trekId, trek.id))
					.orderBy(asc(curatedAlbums.position));
				structureChanged ||=
					trek.secret !== secret ||
					JSON.stringify(albums.map(comparableAlbum)) !==
						JSON.stringify(existingAlbums.map(comparableAlbum));
				break;
			}
			case 'named': {
				namedRounds = parseNamedRounds(input.configuration.rounds);
				const existingRounds = await tx
					.select({
						name: trekRounds.name,
						description: trekRounds.description
					})
					.from(trekRounds)
					.where(eq(trekRounds.trekId, trek.id))
					.orderBy(asc(trekRounds.position));
				structureChanged ||=
					JSON.stringify(namedRounds) !==
					JSON.stringify(
						existingRounds.map((round) => ({
							name: round.name,
							description: round.description
						}))
					);
				break;
			}
		}
		if (!structureChanged) {
			await tx.update(treks).set(details).where(eq(treks.id, trek.id));
			return { structureUpdated: false };
		}

		await tx.delete(trekRounds).where(eq(trekRounds.trekId, trek.id));
		if (trek.type === 'curated') {
			await tx.delete(curatedAlbums).where(eq(curatedAlbums.trekId, trek.id));
		}
		if (trek.type === 'named') {
			await tx
				.delete(namedTrekAlbums)
				.where(eq(namedTrekAlbums.trekId, trek.id));
		}
		const [updatedTrek] = await tx
			.update(treks)
			.set({
				...details,
				startYear,
				endYear,
				secret,
				roundOrder: input.configuration.roundOrder,
				status: 'active',
				completedAt: null
			})
			.where(eq(treks.id, trek.id))
			.returning();

		switch (input.configuration.type) {
			case 'years': {
				const years = getYearRange(updatedTrek);
				const year =
					updatedTrek.roundOrder === 'consecutive'
						? years[0]
						: years[Math.floor(Math.random() * years.length)];
				await tx.insert(trekRounds).values({
					trekId: trek.id,
					position: 1,
					year,
					status: 'selecting'
				});
				break;
			}
			case 'curated':
				await tx.insert(curatedAlbums).values(
					albums.map((album, index) => ({
						...album,
						trekId: trek.id,
						position: index + 1
					}))
				);
				await advanceCuratedRound(tx, updatedTrek);
				break;
			case 'named': {
				const inserted = await tx
					.insert(trekRounds)
					.values(
						namedRounds.map((round, index) => ({
							trekId: trek.id,
							position: index + 1,
							name: round.name,
							description: round.description ?? null,
							status: 'pending' as const
						}))
					)
					.returning();
				const next =
					updatedTrek.roundOrder === 'consecutive'
						? inserted[0]
						: inserted[Math.floor(Math.random() * inserted.length)];
				await tx
					.update(trekRounds)
					.set({ status: 'selecting' })
					.where(eq(trekRounds.id, next.id));
				break;
			}
		}

		return { structureUpdated: true };
	});
}

function comparableAlbum(album: AlbumInput) {
	return {
		spotifyAlbumId: album.spotifyAlbumId ?? null,
		albumName: album.albumName,
		artistName: album.artistName,
		releaseDate: album.releaseDate ?? null,
		imageUrl: album.imageUrl ?? null,
		externalUrl: album.externalUrl ?? null
	};
}

export async function removeParticipant(input: {
	trekId: string;
	ownerId: string;
	participantId: string;
}) {
	await assertOwner(input.trekId, input.ownerId);

	if (input.ownerId === input.participantId) {
		throw new Error('The owner cannot be removed from the trek.');
	}

	const participant = await getMembership(input.trekId, input.participantId);

	if (!participant) {
		throw error(404, 'Participant not found.');
	}

	if (participant.role === 'owner') {
		throw new Error('The owner cannot be removed from the trek.');
	}

	const trek = await getTrek(input.trekId);
	if (isCuratedTrek(trek)) {
		await db.transaction(async (tx) => {
			await lockCuratedTrek(tx, trek.id);
			await tx
				.delete(trekParticipants)
				.where(
					and(
						eq(trekParticipants.trekId, trek.id),
						eq(trekParticipants.userId, input.participantId)
					)
				);
			await refreshCuratedRounds(tx, trek);
		});
		return;
	}

	if (trek?.type === 'named') {
		await db.transaction(async (tx) => {
			await lockTrek(tx, trek.id);
			const round = await getActiveRound(trek.id, tx);
			if (round) {
				await deleteNamedPick(tx, round.id, input.participantId);
			}
			await tx
				.delete(trekParticipants)
				.where(
					and(
						eq(trekParticipants.trekId, trek.id),
						eq(trekParticipants.userId, input.participantId)
					)
				);
			if (round) {
				await refreshNamedRound(tx, trek.id, round.id);
			}
		});
		return;
	}

	const activeRound = await getActiveRound(input.trekId);

	if (activeRound && (await getRatingCountForRound(activeRound.id)) > 0) {
		throw new Error(
			'Participants can be removed after the current year wraps.'
		);
	}

	await db.transaction(async (tx) => {
		if (activeRound) {
			await tx
				.delete(albumSelections)
				.where(
					and(
						eq(albumSelections.roundId, activeRound.id),
						eq(albumSelections.userId, input.participantId)
					)
				);
		}

		await tx
			.delete(trekParticipants)
			.where(
				and(
					eq(trekParticipants.trekId, input.trekId),
					eq(trekParticipants.userId, input.participantId)
				)
			);
	});

	if (activeRound) {
		await refreshRoundState(input.trekId, activeRound.id);
	}
}

/** Delete a Trek while its enrollment rules permit deletion by the owner. */
export async function deleteTrek(input: { trekId: string; userId: string }) {
	const trek = await getTrek(input.trekId);
	if (trek?.type === 'public') {
		await deletePublicTrek(input);
		return;
	}
	await assertOwner(input.trekId, input.userId);

	if ((await getParticipantCount(input.trekId)) > 1) {
		throw new Error(
			'A trek can only be deleted before other participants join.'
		);
	}

	await db.delete(treks).where(eq(treks.id, input.trekId));
}

/** Withdraw a Public Trek before its first enrollment, serialized against joining. */
export async function deletePublicTrek({
	trekId,
	userId
}: {
	trekId: string;
	userId: string;
}) {
	await db.transaction(async (tx) => {
		const trek = await lockTrek(tx, trekId);
		if (trek.type !== 'public') {
			throw error(404, 'Public Trek not found.');
		}
		assertCurator(trek, userId);
		if ((await getParticipantCount(trekId, tx)) > 0) {
			throw error(
				409,
				'A Public Trek can only be deleted before anyone joins.'
			);
		}
		await tx.delete(treks).where(eq(treks.id, trekId));
	});
}

type AlbumSelectionOptions = {
	roundId?: string;
	duplicate?: { kind: 'link'; albumId: string } | { kind: 'separate' };
};

/** Save a pick, or return possible matches that need a named-round picker's decision. */
export async function selectAlbum(
	trekId: string,
	userId: string,
	input: AlbumInput,
	options: AlbumSelectionOptions = {}
) {
	await assertMember(trekId, userId);
	const trek = await getTrek(trekId);
	if (isCuratedTrek(trek) || trek?.type === 'public') {
		throw error(409, 'Curated albums are fixed when the trek is created.');
	}
	validateAlbumInput(input);
	const album = {
		spotifyAlbumId: cleanOptional(input.spotifyAlbumId),
		albumName: input.albumName.trim(),
		artistName: input.artistName.trim(),
		releaseDate: cleanOptional(input.releaseDate),
		imageUrl: cleanOptional(input.imageUrl),
		externalUrl: cleanOptional(input.externalUrl)
	};
	const pickedAt = sql`timezone('UTC', clock_timestamp())`;

	if (trek?.type === 'named') {
		return db.transaction(async (tx) => {
			await lockTrek(tx, trekId);
			await assertMember(trekId, userId, tx);
			const round = await getActiveRound(trekId, tx);
			if (!round || (options.roundId && round.id !== options.roundId)) {
				throw new Error(
					'The active round changed. Choose an album for the current round.'
				);
			}
			if (round.status !== 'selecting') {
				throw new Error('Album selections are locked once rating starts.');
			}

			const [previousPick] = await tx
				.select({
					namedAlbumId: albumSelections.namedAlbumId,
					...selectionMetadata
				})
				.from(albumSelections)
				.where(
					and(
						eq(albumSelections.roundId, round.id),
						eq(albumSelections.userId, userId)
					)
				);
			const repeatsPick =
				previousPick &&
				Object.entries(album).every(
					([key, value]) => previousPick[key as keyof typeof album] === value
				);
			if (repeatsPick && options.duplicate?.kind !== 'link') {
				return;
			}

			let namedAlbumId: string | undefined;
			if (options.duplicate?.kind !== 'separate') {
				const candidates = await tx
					.select({
						albumId: sql<string>`${albumSelections.namedAlbumId}`,
						albumName: albumSelections.albumName,
						artistName: albumSelections.artistName,
						spotifyAlbumId: albumSelections.spotifyAlbumId,
						externalUrl: albumSelections.externalUrl,
						releaseDate: albumSelections.releaseDate,
						roundName: trekRounds.name
					})
					.from(albumSelections)
					.innerJoin(trekRounds, eq(trekRounds.id, albumSelections.roundId))
					.where(
						and(
							eq(trekRounds.trekId, trekId),
							isNotNull(albumSelections.namedAlbumId),
							sql`not (${albumSelections.roundId} = ${round.id} and ${albumSelections.userId} = ${userId})`
						)
					)
					.orderBy(asc(albumSelections.createdAt), asc(albumSelections.id));
				const matches = findAlbumMatches(album, candidates);
				const requestedId =
					options.duplicate?.kind === 'link'
						? options.duplicate.albumId
						: undefined;
				namedAlbumId = matches.find(
					(match) => match.albumId === requestedId
				)?.albumId;
				if (!namedAlbumId && matches.length > 0) {
					return { matches, roundId: round.id };
				}
				if (requestedId && !namedAlbumId) {
					throw new Error(
						'That match is no longer available. Save the album again to continue.'
					);
				}
			}

			if (repeatsPick && namedAlbumId === previousPick.namedAlbumId) {
				return;
			}
			if (!namedAlbumId) {
				const [created] = await tx
					.insert(namedTrekAlbums)
					.values({ trekId })
					.returning();
				namedAlbumId = created.id;
			}
			const values = { ...album, namedAlbumId };
			await tx
				.insert(albumSelections)
				.values({ ...values, roundId: round.id, userId, createdAt: pickedAt })
				.onConflictDoUpdate({
					target: [albumSelections.roundId, albumSelections.userId],
					set: {
						...values,
						createdAt:
							namedAlbumId === previousPick?.namedAlbumId ? undefined : pickedAt
					}
				});
			if (
				previousPick?.namedAlbumId &&
				previousPick.namedAlbumId !== namedAlbumId
			) {
				await deleteUnusedNamedAlbum(tx, previousPick.namedAlbumId);
			}
			await refreshNamedRound(tx, trekId, round.id);
		});
	}

	const round = await getActiveRound(trekId);

	if (!round) {
		throw error(409, 'Randomize the next year before selecting an album.');
	}

	if (round.status !== 'selecting') {
		throw error(409, 'Album selections are locked once rating starts.');
	}

	await db
		.insert(albumSelections)
		.values({ ...album, roundId: round.id, userId, createdAt: pickedAt })
		.onConflictDoUpdate({
			target: [albumSelections.roundId, albumSelections.userId],
			set: {
				...album,
				createdAt: sql`case
					when (lower(${albumSelections.albumName}), lower(${albumSelections.artistName}), ${albumSelections.spotifyAlbumId})
						is distinct from (lower(${album.albumName}), lower(${album.artistName}), ${album.spotifyAlbumId})
					then ${pickedAt}
					else ${albumSelections.createdAt}
				end`
			}
		});

	await refreshRoundState(trekId, round.id);
}

export async function deleteOwnSelection(input: {
	trekId: string;
	userId: string;
	roundId?: string;
}) {
	await assertMember(input.trekId, input.userId);

	const trek = await getTrek(input.trekId);
	if (isCuratedTrek(trek) || trek?.type === 'public') {
		throw error(409, 'Curated albums cannot be deleted.');
	}
	if (trek?.type === 'named') {
		await db.transaction(async (tx) => {
			await lockTrek(tx, trek.id);
			await assertMember(trek.id, input.userId, tx);
			const round = await getActiveRound(trek.id, tx);
			if (!round || (input.roundId && round.id !== input.roundId)) {
				throw new Error('The active round changed.');
			}
			if (!(await deleteNamedPick(tx, round.id, input.userId))) {
				throw new Error('Album selection not found.');
			}
			await refreshNamedRound(tx, trek.id, round.id);
		});
		return;
	}

	const round = await getActiveRound(input.trekId);

	if (!round) {
		throw error(409, 'There is no active year selection to delete.');
	}

	if ((await getRatingCountForRound(round.id)) > 0) {
		throw new Error('Album selections are locked after ratings begin.');
	}

	const deletedRows = await db
		.delete(albumSelections)
		.where(
			and(
				eq(albumSelections.roundId, round.id),
				eq(albumSelections.userId, input.userId)
			)
		)
		.returning({ id: albumSelections.id });

	if (deletedRows.length === 0) {
		throw error(404, 'Album selection not found.');
	}

	await refreshRoundState(input.trekId, round.id);
}

type SelectionRating = {
	userId: string;
	selectionId: string;
	scoreTenth: number;
	note?: string | null;
};

/** Rate a pick, opening the next Public Trek Round for this listener on their first Rating. */
export async function rateSelection(
	input: SelectionRating & { trekId: string }
) {
	await assertMember(input.trekId, input.userId);

	if (
		!Number.isInteger(input.scoreTenth) ||
		input.scoreTenth < RatingScale.minimum * RatingScale.tenthsPerPoint ||
		input.scoreTenth > RatingScale.maximum * RatingScale.tenthsPerPoint
	) {
		throw new Error('Rating must be between 0 and 5.');
	}

	const trek = await getTrek(input.trekId);
	if (trek?.type === 'public') {
		await db.transaction(async (tx) => {
			// Serialize one listener's submissions without locking other listeners' progress.
			const [member] = await tx
				.select({ userId: trekParticipants.userId })
				.from(trekParticipants)
				.where(
					and(
						eq(trekParticipants.trekId, trek.id),
						eq(trekParticipants.userId, input.userId)
					)
				)
				.for('update');
			if (!member) {
				throw error(403, 'You are not a participant in this trek.');
			}
			const albums = await getPublicTrekAlbums(trek.id, input.userId, tx);
			const album = albums.find(({ id }) => id === input.selectionId);
			if (!album) {
				throw error(404, 'Album selection not found.');
			}
			if (
				!album.rating &&
				album.id !== getPublicProgress(albums).currentPickId
			) {
				throw error(409, 'Rate your current album before moving on.');
			}
			await saveSelectionRating(tx, input);
		});
		return;
	}
	if (trek?.type === 'named') {
		await db.transaction(async (tx) => {
			await lockTrek(tx, trek.id);
			await assertMember(trek.id, input.userId, tx);
			const round = await getActiveRound(trek.id, tx);
			if (round?.status !== 'rating') {
				throw new Error('Ratings are only open during the active round.');
			}
			const [selection] = await tx
				.select({ namedAlbumId: albumSelections.namedAlbumId })
				.from(albumSelections)
				.where(
					and(
						eq(albumSelections.id, input.selectionId),
						eq(albumSelections.roundId, round.id)
					)
				);
			if (!selection?.namedAlbumId) {
				throw new Error('Album selection not found in the active round.');
			}
			const now = new Date();
			const values = {
				scoreTenth: input.scoreTenth,
				note: cleanOptional(input.note),
				updatedAt: now
			};
			const [saved] = await tx
				.insert(ratings)
				.values({
					...values,
					namedAlbumId: selection.namedAlbumId,
					namedRoundId: round.id,
					userId: input.userId,
					createdAt: now
				})
				.onConflictDoUpdate({
					target: [ratings.namedAlbumId, ratings.userId],
					set: values,
					setWhere: eq(ratings.namedRoundId, round.id)
				})
				.returning({ id: ratings.id });
			if (!saved) {
				throw new Error(
					'Your rating from the earlier round already counts for this album.'
				);
			}
			await refreshNamedRound(tx, trek.id, round.id);
		});
		return;
	}

	if (isCuratedTrek(trek)) {
		await db.transaction(async (tx) => {
			const trek = await lockCuratedTrek(tx, input.trekId);
			const [member] = await tx
				.select()
				.from(trekParticipants)
				.where(
					and(
						eq(trekParticipants.trekId, trek.id),
						eq(trekParticipants.userId, input.userId)
					)
				);
			if (!member) throw error(403, 'You are not a participant in this trek.');
			const [selection] = await tx
				.select({ id: albumSelections.id, status: trekRounds.status })
				.from(albumSelections)
				.innerJoin(trekRounds, eq(albumSelections.roundId, trekRounds.id))
				.where(
					and(
						eq(albumSelections.id, input.selectionId),
						eq(trekRounds.trekId, trek.id)
					)
				);
			if (!selection) throw error(404, 'Album selection not found.');
			if (selection.status !== 'rating')
				throw error(409, 'This album round is already completed.');
			await saveSelectionRating(tx, input);
			await refreshCuratedRounds(tx, trek);
		});
		return;
	}

	const selection = (
		await db
			.select({
				selectionId: albumSelections.id,
				roundId: albumSelections.roundId,
				roundStatus: trekRounds.status
			})
			.from(albumSelections)
			.innerJoin(trekRounds, eq(albumSelections.roundId, trekRounds.id))
			.where(
				and(
					eq(albumSelections.id, input.selectionId),
					eq(trekRounds.trekId, input.trekId)
				)
			)
			.limit(1)
	)[0];

	if (!selection) {
		throw error(404, 'Album selection not found.');
	}

	if (selection.roundStatus !== 'rating') {
		throw error(
			409,
			'Ratings open after every participant has selected an album.'
		);
	}

	const now = new Date();

	await db
		.insert(ratings)
		.values({
			selectionId: input.selectionId,
			userId: input.userId,
			scoreTenth: input.scoreTenth,
			note: cleanOptional(input.note),
			updatedAt: now
		})
		.onConflictDoUpdate({
			target: [ratings.selectionId, ratings.userId],
			set: {
				scoreTenth: input.scoreTenth,
				note: cleanOptional(input.note),
				updatedAt: now
			}
		});

	await refreshRoundState(input.trekId, selection.roundId);
}

/** Save one Rating for the validated Album pick and listener. */
function saveSelectionRating(tx: TrekTransaction, input: SelectionRating) {
	const values = {
		scoreTenth: input.scoreTenth,
		note: cleanOptional(input.note),
		updatedAt: new Date()
	};
	return tx
		.insert(ratings)
		.values({ ...values, selectionId: input.selectionId, userId: input.userId })
		.onConflictDoUpdate({
			target: [ratings.selectionId, ratings.userId],
			set: values
		});
}

export async function advanceTrek(trekId: string, userId: string) {
	await assertMember(trekId, userId);

	return startNextRound(trekId);
}

export async function startNextRound(trekId: string) {
	const trek = await getTrek(trekId);

	if (!trek) {
		throw error(404, 'Trek not found.');
	}

	switch (trek.type) {
		case 'public':
			throw error(
				409,
				'Public Trek listeners advance by rating their current album.'
			);
		case 'curated':
			return db.transaction(async (tx) =>
				advanceCuratedRound(tx, await lockCuratedTrek(tx, trekId))
			);
		case 'named':
			return db.transaction(async (tx) => {
				const locked = await lockTrek(tx, trekId);
				const activeRound = await getActiveRound(trekId, tx);
				if (activeRound) {
					return activeRound;
				}
				if (locked.status === 'completed') {
					return null;
				}
				const pendingRounds = (await getRounds(trekId, tx)).filter(
					(round) => round.status === 'pending'
				);
				if (!pendingRounds.length) {
					await completeTrek(trekId, tx);
					return null;
				}
				const round =
					locked.roundOrder === 'consecutive'
						? pendingRounds[0]
						: pendingRounds[Math.floor(Math.random() * pendingRounds.length)];
				const [started] = await tx
					.update(trekRounds)
					.set({ status: 'selecting' })
					.where(eq(trekRounds.id, round.id))
					.returning();
				return started ?? null;
			});
		case 'years':
			break;
	}

	const activeRound = await getActiveRound(trekId);

	if (activeRound) {
		return activeRound;
	}

	const rounds = await getRounds(trekId);
	const remainingYears = getRemainingYears(trek, rounds);

	if (remainingYears.length === 0) {
		await completeTrek(trekId);
		return null;
	}

	const year =
		trek.roundOrder === 'consecutive'
			? remainingYears[0]
			: remainingYears[Math.floor(Math.random() * remainingYears.length)];

	const insertedRounds = await db
		.insert(trekRounds)
		.values({
			trekId,
			position: rounds.length + 1,
			year,
			status: 'selecting'
		})
		.returning();

	return insertedRounds[0] ?? null;
}

export async function getUser(userId: string) {
	const user = (await db.select().from(users).where(eq(users.id, userId))).at(
		0
	);
	if (!user) {
		throw error(404, 'User not found.');
	}

	return user;
}

export async function getTrekMemberships(userId: string) {
	const rows = await db
		.select()
		.from(trekParticipants)
		.where(eq(trekParticipants.userId, userId));

	return rows;
}

async function assertMember(
	trekId: string,
	userId: string,
	reader: DatabaseReader = db
) {
	const membership = await getMembership(trekId, userId, reader);

	if (!membership) {
		throw error(403, 'You are not a participant in this trek.');
	}

	return membership;
}

async function assertOwner(trekId: string, userId: string) {
	const membership = await assertMember(trekId, userId);

	if (membership.role !== 'owner') {
		throw error(403, 'Only the trek owner can do that.');
	}

	return membership;
}

/** Public Trek ownership exists independently of enrollment. */
function assertCurator(trek: Trek, userId: string) {
	if (trek.createdBy !== userId) {
		throw error(403, 'Only the Curator can do that.');
	}
}

async function getTrek(trekId: string) {
	const rows = await db
		.select()
		.from(treks)
		.where(eq(treks.id, trekId))
		.limit(1);

	return rows[0] ?? null;
}

async function getMembership(
	trekId: string,
	userId: string,
	reader: DatabaseReader = db
) {
	const rows = await reader
		.select()
		.from(trekParticipants)
		.where(
			and(
				eq(trekParticipants.trekId, trekId),
				eq(trekParticipants.userId, userId)
			)
		)
		.limit(1);

	return rows[0] ?? null;
}

async function getParticipantCount(
	trekId: string,
	reader: DatabaseReader = db
) {
	const rows = await reader
		.select({ value: count() })
		.from(trekParticipants)
		.where(eq(trekParticipants.trekId, trekId))
		.limit(1);

	return rows[0]?.value ?? 0;
}

async function getRounds(trekId: string, reader: DatabaseReader = db) {
	return reader
		.select()
		.from(trekRounds)
		.where(eq(trekRounds.trekId, trekId))
		.orderBy(asc(trekRounds.position));
}

async function getActiveRound(trekId: string, reader: DatabaseReader = db) {
	const rows = await reader
		.select()
		.from(trekRounds)
		.where(
			and(
				eq(trekRounds.trekId, trekId),
				inArray(trekRounds.status, ['selecting', 'rating'])
			)
		)
		.orderBy(asc(trekRounds.position))
		.limit(1);

	return rows[0] ?? null;
}

function isActiveRound(round: TrekRound) {
	return round.status === 'selecting' || round.status === 'rating';
}

function isCuratedTrek(trek: Trek | null) {
	return trek?.type === 'curated';
}

async function getRatingCountForRound(roundId: string) {
	const selectionIds = (
		await db
			.select({ id: albumSelections.id })
			.from(albumSelections)
			.where(eq(albumSelections.roundId, roundId))
	).map((selection) => selection.id);

	if (selectionIds.length === 0) {
		return 0;
	}

	const rows = await db
		.select({ value: count() })
		.from(ratings)
		.where(inArray(ratings.selectionId, selectionIds))
		.limit(1);

	return rows[0]?.value ?? 0;
}

async function getSelectionsForRound(
	roundId: string,
	userId: string,
	participantIds: string[] | undefined,
	hideRatings: boolean
) {
	const selections = await db
		.select({
			id: albumSelections.id,
			albumId: selectionAlbumId,
			roundId: albumSelections.roundId,
			userId: albumSelections.userId,
			...selectionMetadata,
			createdAt: albumSelections.createdAt,
			userName: users.name,
			userEmail: users.email,
			userImage: users.image
		})
		.from(albumSelections)
		.innerJoin(users, eq(albumSelections.userId, users.id))
		.where(eq(albumSelections.roundId, roundId))
		.orderBy(asc(albumSelections.createdAt), asc(albumSelections.id));

	const albumIds = selections.map((selection) => selection.albumId);
	const ratingRows =
		!hideRatings && albumIds.length > 0
			? await db
					.select({
						albumId: ratingAlbumId,
						namedRoundId: ratings.namedRoundId,
						userId: ratings.userId,
						scoreTenth: ratings.scoreTenth,
						note: ratings.note
					})
					.from(ratings)
					.where(
						and(
							ratingsForAlbums(albumIds),
							participantIds
								? inArray(ratings.userId, participantIds)
								: undefined
						)
					)
			: [];

	return flagSharedRoundRatings(selections).map((selection) => {
		const selectionRatings = ratingRows.filter(
			(rating) => rating.albumId === selection.albumId
		);
		const scoreTotal = selectionRatings.reduce(
			(sum, rating) => sum + rating.scoreTenth,
			0
		);
		const myRating =
			selectionRatings.find((rating) => rating.userId === userId) ?? null;

		return {
			...selection,
			submittedBy: getProviderName({
				name: selection.userName,
				email: selection.userEmail
			}),
			ratingCount: selectionRatings.length,
			hasRatingFromRound: selectionRatings.some(
				(rating) => !rating.namedRoundId || rating.namedRoundId === roundId
			),
			averageScore:
				selectionRatings.length > 0
					? formatScore(scoreTotal / selectionRatings.length)
					: null,
			myRating: myRating
				? {
						...myRating,
						isCarriedOver: Boolean(
							myRating.namedRoundId && myRating.namedRoundId !== roundId
						),
						displayScore: formatScore(myRating.scoreTenth)
					}
				: null
		};
	});
}

function flagSharedRoundRatings<T extends { albumId: string }>(
	selections: T[]
) {
	const seen = new Set<string>();
	return selections.map((selection) => {
		const sharesRoundRating = seen.has(selection.albumId);
		seen.add(selection.albumId);
		return { ...selection, sharesRoundRating };
	});
}

function ratingsForAlbums(albumIds: string[]) {
	return or(
		inArray(ratings.selectionId, albumIds),
		inArray(ratings.namedAlbumId, albumIds)
	);
}

async function getSelectionsForConcludedRound(round: TrekRound) {
	const selections = await db
		.select({
			id: albumSelections.id,
			albumId: selectionAlbumId,
			roundId: albumSelections.roundId,
			userId: albumSelections.userId,
			...selectionMetadata,
			createdAt: albumSelections.createdAt,
			userName: users.name,
			userEmail: users.email,
			userImage: users.image
		})
		.from(albumSelections)
		.innerJoin(users, eq(albumSelections.userId, users.id))
		.where(eq(albumSelections.roundId, round.id))
		.orderBy(asc(albumSelections.createdAt), asc(albumSelections.id));

	const albumIds = selections.map((selection) => selection.albumId);
	const ratingRows =
		albumIds.length > 0
			? await db
					.select({
						albumId: ratingAlbumId,
						userId: ratings.userId,
						scoreTenth: ratings.scoreTenth,
						note: ratings.note,
						userName: users.name,
						userEmail: users.email,
						userImage: users.image
					})
					.from(ratings)
					.innerJoin(users, eq(ratings.userId, users.id))
					.where(
						and(
							ratingsForAlbums(albumIds),
							// A later round can collect new listeners' ratings for this album.
							or(
								isNotNull(ratings.selectionId),
								eq(ratings.namedRoundId, round.id),
								round.completedAt
									? lte(ratings.createdAt, round.completedAt)
									: undefined
							),
							round.namedRatingParticipantIds
								? inArray(ratings.userId, round.namedRatingParticipantIds)
								: undefined
						)
					)
					.orderBy(asc(users.name), asc(users.email))
			: [];

	return flagSharedRoundRatings(selections).map((selection) => {
		const selectionRatings = ratingRows.filter(
			(rating) => rating.albumId === selection.albumId
		);
		const scoreTotal = selectionRatings.reduce(
			(sum, rating) => sum + rating.scoreTenth,
			0
		);

		return {
			...selection,
			submittedBy: getProviderName({
				name: selection.userName,
				email: selection.userEmail
			}),
			ratingCount: selectionRatings.length,
			averageScore:
				selectionRatings.length > 0
					? formatScore(scoreTotal / selectionRatings.length)
					: null,
			ratings: selectionRatings.map((rating) => ({
				...rating,
				displayName: getProviderName({
					name: rating.userName,
					email: rating.userEmail
				}),
				displayScore: formatScore(rating.scoreTenth)
			}))
		};
	});
}

type AlbumSelection = {
	id: string;
	albumId: string;
	roundId: string;
	userId: string;
	spotifyAlbumId: string | null;
	albumName: string;
	artistName: string;
	releaseDate: string | null;
	imageUrl: string | null;
	externalUrl: string | null;
	createdAt: Date;
	year: number | null;
	roundPosition: number;
	userName: string | null;
	userEmail: string | null;
};

function getRatedAlbumPick() {
	return db
		.select({
			id: albumSelections.id,
			albumId: selectionAlbumId,
			roundId: albumSelections.roundId,
			userId: albumSelections.userId,
			createdAt: albumSelections.createdAt,
			...selectionMetadata
		})
		.from(albumSelections)
		.where(
			or(
				eq(albumSelections.id, ratings.selectionId),
				eq(albumSelections.namedAlbumId, ratings.namedAlbumId)
			)
		)
		.orderBy(asc(albumSelections.createdAt), asc(albumSelections.id))
		.limit(1)
		.as('rated_album');
}

export async function getRankedAlbumsForUser(
	userId: string,
	{ limit, offset } = { limit: 10, offset: 0 },
	trekId?: string
) {
	try {
		const album = getRatedAlbumPick();
		const selections = await db
			.select({
				id: album.id,
				roundId: album.roundId,
				userId: album.userId,
				spotifyAlbumId: album.spotifyAlbumId,
				albumName: album.albumName,
				artistName: album.artistName,
				releaseDate: album.releaseDate,
				imageUrl: album.imageUrl,
				externalUrl: album.externalUrl,
				createdAt: album.createdAt,
				year: trekRounds.year,
				trekId: trekRounds.trekId,
				trekName: treks.name,
				trekType: treks.type,
				roundPosition: trekRounds.position,
				userName: users.name,
				userEmail: users.email,
				rating: ratings.scoreTenth,
				rank: sql<number>`rank() over (order by ${ratings.scoreTenth} desc)`.mapWith(
					Number
				),
				ratingNote: ratings.note,
				roundStatus: trekRounds.status
			})
			.from(ratings)
			.innerJoinLateral(album, sql`true`)
			.innerJoin(users, eq(album.userId, users.id))
			.innerJoin(trekRounds, eq(album.roundId, trekRounds.id))
			.innerJoin(treks, eq(trekRounds.trekId, treks.id))
			.where(
				trekId
					? and(eq(ratings.userId, userId), eq(trekRounds.trekId, trekId))
					: eq(ratings.userId, userId)
			)
			.orderBy(desc(ratings.scoreTenth), asc(album.createdAt), asc(album.id))
			.limit(limit)
			.offset(offset);

		return selections;
	} catch (err: unknown) {
		console.error('Error:', err);
		throw err;
	}
}

export async function getAlbumCountForUser(userId: string, trekId?: string) {
	const album = getRatedAlbumPick();
	const query = db.select({ count: count() }).from(ratings);

	const rows = trekId
		? await query
				.innerJoinLateral(album, sql`true`)
				.innerJoin(trekRounds, eq(album.roundId, trekRounds.id))
				.where(and(eq(ratings.userId, userId), eq(trekRounds.trekId, trekId)))
		: await query.where(eq(ratings.userId, userId));
	return rows[0]?.count ?? 0;
}

export async function getAlbumCountForTrek(trekId: string) {
	const selection = await db
		.select({ count: countDistinct(selectionAlbumId) })
		.from(albumSelections)
		.innerJoin(trekRounds, eq(albumSelections.roundId, trekRounds.id))
		.where(
			and(eq(trekRounds.trekId, trekId), eq(trekRounds.status, 'completed'))
		);

	return selection.at(0)?.count ?? 0;
}

export async function getRankedAlbumsForTrek(
	trekId: string,
	{ limit, offset } = { limit: 10, offset: 0 }
) {
	const selections = await db
		.select({
			id: albumSelections.id,
			albumId: selectionAlbumId,
			roundId: albumSelections.roundId,
			userId: albumSelections.userId,
			spotifyAlbumId: albumSelections.spotifyAlbumId,
			albumName: albumSelections.albumName,
			artistName: albumSelections.artistName,
			releaseDate: albumSelections.releaseDate,
			imageUrl: albumSelections.imageUrl,
			externalUrl: albumSelections.externalUrl,
			createdAt: albumSelections.createdAt,
			year: trekRounds.year,
			roundPosition: trekRounds.position,
			userName: users.name,
			userEmail: users.email
		})
		.from(albumSelections)
		.innerJoin(trekRounds, eq(albumSelections.roundId, trekRounds.id))
		.innerJoin(users, eq(albumSelections.userId, users.id))
		.where(
			and(eq(trekRounds.trekId, trekId), eq(trekRounds.status, 'completed'))
		)
		.orderBy(
			asc(trekRounds.year),
			asc(albumSelections.createdAt),
			asc(albumSelections.id)
		);

	const distinctAlbums = flagSharedRoundRatings(selections).filter(
		(selection) => !selection.sharesRoundRating
	);
	const resolvedRanked = resolveRanking(distinctAlbums);

	if (!limit) {
		return resolvedRanked;
	}

	return (await resolvedRanked).slice(offset, offset + limit);
}

async function resolveRanking(selections: AlbumSelection[]) {
	const albumIds = selections.map((selection) => selection.albumId);
	const query = db
		.select({
			albumId: ratingAlbumId,
			scoreTenth: ratings.scoreTenth
		})
		.from(ratings)
		.where(ratingsForAlbums(albumIds));

	const ratingRows = albumIds.length > 0 ? await query : [];
	const ratingsByAlbum = new Map<string, number[]>();

	for (const rating of ratingRows) {
		const values = ratingsByAlbum.get(rating.albumId) ?? [];
		values.push(rating.scoreTenth);
		ratingsByAlbum.set(rating.albumId, values);
	}

	const sorted = selections
		.map((selection) => {
			const scoreValues = ratingsByAlbum.get(selection.albumId) ?? [];
			const scoreTotal = scoreValues.reduce((sum, score) => sum + score, 0);
			const averageScoreTenth =
				scoreValues.length > 0 ? scoreTotal / scoreValues.length : null;

			return {
				...selection,
				submittedBy: getProviderName({
					name: selection.userName,
					email: selection.userEmail
				}),
				ratingCount: scoreValues.length,
				averageScoreTenth,
				averageScore: formatScore(averageScoreTenth)
			};
		})
		.sort(compareRankedAlbums);
	return rankByScore(sorted, (album) => album.averageScoreTenth);
}

type RankedAlbum = {
	averageScoreTenth: number | null;
	ratingCount: number;
	year?: number | null;
	albumName: string;
	artistName: string;
};

/** Order rated albums by average, breaking score ties with the existing album order. */
function compareRankedAlbums(left: RankedAlbum, right: RankedAlbum) {
	if (left.averageScoreTenth !== null && right.averageScoreTenth !== null) {
		const scoreOrder =
			right.averageScoreTenth - left.averageScoreTenth ||
			right.ratingCount - left.ratingCount;
		if (scoreOrder !== 0) {
			return scoreOrder;
		}
	} else if (left.averageScoreTenth !== right.averageScoreTenth) {
		return left.averageScoreTenth === null ? 1 : -1;
	}
	return (
		(left.year ?? 0) - (right.year ?? 0) ||
		left.albumName.localeCompare(right.albumName) ||
		left.artistName.localeCompare(right.artistName)
	);
}

export async function getRankedConcludedYearsCountForTrek(trekId: string) {
	const selection = await db
		.select({ count: count() })
		.from(trekRounds)
		.where(
			and(
				eq(trekRounds.trekId, trekId),
				eq(trekRounds.status, 'completed'),
				isNotNull(trekRounds.year)
			)
		);

	return selection.at(0)?.count ?? 0;
}

export async function getRankedConcludedYearsForTrek(
	trekId: string | undefined,
	{ limit, offset } = { limit: 10, offset: 0 },
	userId?: string
) {
	const concludedRounds = await db
		.select({
			roundId: trekRounds.id,
			year: trekRounds.year,
			position: trekRounds.position,
			trekId: trekRounds.trekId,
			trekName: treks.name
		})
		.from(trekRounds)
		.innerJoin(treks, eq(trekRounds.trekId, treks.id))
		.where(
			and(
				trekId ? eq(trekRounds.trekId, trekId) : undefined,
				eq(trekRounds.status, 'completed'),
				isNotNull(trekRounds.year),
				userId
					? inArray(
							trekRounds.id,
							db
								.select({ roundId: albumSelections.roundId })
								.from(ratings)
								.innerJoin(
									albumSelections,
									eq(ratings.selectionId, albumSelections.id)
								)
								.where(eq(ratings.userId, userId))
						)
					: undefined
			)
		)
		.orderBy(asc(trekRounds.year));

	const roundIds = concludedRounds.map((round) => round.roundId);
	const selections =
		roundIds.length > 0
			? await db
					.select({
						id: albumSelections.id,
						roundId: albumSelections.roundId,
						albumName: albumSelections.albumName,
						artistName: albumSelections.artistName,
						imageUrl: albumSelections.imageUrl,
						releaseDate: albumSelections.releaseDate
					})
					.from(albumSelections)
					.where(inArray(albumSelections.roundId, roundIds))
			: [];
	const selectionRoundIds = new Map(
		selections.map((selection) => [selection.id, selection.roundId])
	);

	type Stats = {
		albumCount: number;
		ratingCount: number;
		scoreTotal: number;
		albums: SimpleAlbum[];
	};

	const statsByRound = new Map(
		concludedRounds.map((round) => [
			round.roundId,
			{
				albumCount: 0,
				ratingCount: 0,
				scoreTotal: 0,
				albums: []
			} as Stats
		])
	);

	const selectionIds: string[] = [];

	for (const selection of selections) {
		selectionIds.push(selection.id);
		const stats = statsByRound.get(selection.roundId);
		if (stats) {
			stats.albumCount += 1;
			stats.albums.push(selection as SimpleAlbum);
		}
	}

	const ratingRows =
		selectionIds.length > 0
			? await db
					.select({
						selectionId: ratings.selectionId,
						scoreTenth: ratings.scoreTenth
					})
					.from(ratings)
					.where(
						and(
							inArray(ratings.selectionId, selectionIds),
							userId ? eq(ratings.userId, userId) : undefined
						)
					)
			: [];

	for (const rating of ratingRows) {
		const roundId = rating.selectionId
			? selectionRoundIds.get(rating.selectionId)
			: undefined;
		const stats = roundId ? statsByRound.get(roundId) : null;

		if (stats) {
			stats.ratingCount += 1;
			stats.scoreTotal += rating.scoreTenth;
		}
	}

	const allRows = concludedRounds
		.map((round) => {
			const stats = statsByRound.get(round.roundId);
			const ratingCount = stats?.ratingCount ?? 0;
			const averageScoreTenth =
				stats && ratingCount > 0 ? stats.scoreTotal / ratingCount : null;

			return {
				...round,
				year: round.year!,
				albumCount: stats?.albumCount ?? 0,
				ratingCount,
				averageScoreTenth,
				averageScore: formatScore(averageScoreTenth),
				albums: stats?.albums ?? null
			};
		})
		.filter((round) => !userId || round.ratingCount > 0)
		.sort((left, right) => {
			if (left.averageScoreTenth === null && right.averageScoreTenth === null) {
				return (left.year ?? 0) - (right.year ?? 0);
			}

			if (left.averageScoreTenth === null) return 1;
			if (right.averageScoreTenth === null) return -1;

			return (
				right.averageScoreTenth - left.averageScoreTenth ||
				right.ratingCount - left.ratingCount ||
				right.albumCount - left.albumCount ||
				(left.year ?? 0) - (right.year ?? 0) ||
				left.roundId.localeCompare(right.roundId)
			);
		});

	const rankedRows = rankByScore(allRows, (year) => year.averageScoreTenth);

	if (!limit) {
		return rankedRows;
	}

	return rankedRows.slice(offset, offset + limit);
}

async function refreshRoundState(trekId: string, roundId: string) {
	const participantCount = await getParticipantCount(trekId);
	const selectionIds = (
		await db
			.select({ id: albumSelections.id })
			.from(albumSelections)
			.where(eq(albumSelections.roundId, roundId))
	).map((selection) => selection.id);

	let nextStatus: RoundStatus = 'selecting';

	if (participantCount > 0 && selectionIds.length >= participantCount) {
		const ratingCount =
			selectionIds.length > 0
				? ((
						await db
							.select({ value: count() })
							.from(ratings)
							.where(inArray(ratings.selectionId, selectionIds))
							.limit(1)
					)[0]?.value ?? 0)
				: 0;

		nextStatus =
			ratingCount >= participantCount * selectionIds.length
				? 'completed'
				: 'rating';
	}

	const now = new Date();

	await db
		.update(trekRounds)
		.set({
			status: nextStatus,
			completedAt: nextStatus === 'completed' ? now : null
		})
		.where(eq(trekRounds.id, roundId));

	if (nextStatus === 'completed') {
		const [trek, rounds] = await Promise.all([
			getTrek(trekId),
			getRounds(trekId)
		]);

		if (trek && !hasRemainingRounds(trek, rounds)) {
			await completeTrek(trekId);
		}
	}
}

async function completeTrek(trekId: string, reader: DatabaseReader = db) {
	await reader
		.update(treks)
		.set({
			status: 'completed',
			completedAt: new Date()
		})
		.where(eq(treks.id, trekId));
}

function getYearRange(trek: Pick<Trek, 'startYear' | 'endYear'>) {
	const years: number[] = [];
	if (trek.startYear === null || trek.endYear === null) return years;

	for (let year = trek.startYear; year <= trek.endYear; year += 1) {
		years.push(year);
	}

	return years;
}

function getRemainingYears(
	trek: Pick<Trek, 'startYear' | 'endYear'>,
	rounds: TrekRound[]
) {
	const generatedYears = new Set(rounds.map((round) => round.year));

	return getYearRange(trek).filter((year) => !generatedYears.has(year));
}

async function getTrekRoundCount(trek: Trek, rounds: TrekRound[]) {
	switch (trek.type) {
		case 'years':
			return getYearRange(trek).length;
		case 'curated':
			return (await getCuratedAlbums(trek.id)).length;
		case 'named':
		case 'public':
			return rounds.length;
	}
}

function getTrekRoundCountFromData(
	trek: Trek,
	rounds: TrekRound[],
	curatedCount: number
) {
	switch (trek.type) {
		case 'years':
			return getYearRange(trek).length;
		case 'curated':
			return curatedCount;
		case 'named':
		case 'public':
			return rounds.length;
	}
}

function getRemainingRoundCount(
	trek: Trek,
	rounds: TrekRound[],
	curatedCount: number,
	completedCount: number,
	remainingYearCount: number
) {
	switch (trek.type) {
		case 'years':
			return remainingYearCount;
		case 'curated':
			return curatedCount - completedCount;
		case 'named':
		case 'public':
			return rounds.filter((round) => round.status === 'pending').length;
	}
}

function getRatingParticipantIds(
	trek: Trek,
	participants: { userId: string }[]
) {
	switch (trek.type) {
		case 'years':
			return undefined;
		case 'named':
		case 'curated':
			return participants.map((participant) => participant.userId);
	}
}

async function getCuratedListForTrek(
	trek: Trek,
	isOwner: boolean,
	rounds: TrekRound[]
) {
	switch (trek.type) {
		case 'years':
		case 'named':
		case 'public':
			return [];
		case 'curated': {
			const albums = await getCuratedAlbums(trek.id);
			const revealedIds = new Set(
				rounds.map((round) => round.curatedAlbumId).filter(Boolean)
			);

			return albums.map((album) => {
				const isRevealed = !trek.secret || isOwner || revealedIds.has(album.id);

				return isRevealed
					? { ...album, isRevealed }
					: {
							...album,
							spotifyAlbumId: null,
							albumName: obfuscateTextShape(
								album.albumName,
								`${album.id}:album`
							),
							artistName: obfuscateTextShape(
								album.artistName,
								`${album.id}:artist`
							),
							releaseDate: null,
							imageUrl: null,
							externalUrl: null,
							isRevealed
						};
			});
		}
	}
}

function obfuscateTextShape(value: string, seed: string) {
	let state = hashString(seed);
	const nextIndex = (length: number) => {
		state ^= state << 13;
		state ^= state >>> 17;
		state ^= state << 5;
		return (state >>> 0) % length;
	};
	const replacement = (character: string, alphabet: string) => {
		let index = nextIndex(alphabet.length);
		if (alphabet[index]?.toLowerCase() === character.toLowerCase()) {
			index = (index + 1) % alphabet.length;
		}
		return alphabet[index];
	};

	return [...value]
		.map((character) => {
			if (/\p{Lu}/u.test(character)) {
				if (/[MW]/.test(character)) return replacement(character, 'MW');
				if (character === 'I') return 'I';
				return replacement(character, 'ABCDEFGHJKLNOPQRSTUVXYZ');
			}
			if (/\p{Ll}/u.test(character)) {
				if (/[mw]/.test(character)) return replacement(character, 'mw');
				if (/[il]/.test(character)) return replacement(character, 'il');
				return replacement(character, 'abcdefghjknopqrstuvxyz');
			}
			if (/\p{L}/u.test(character)) {
				return replacement(character, 'abcdefghjknopqrstuvxyz');
			}
			if (/\p{N}/u.test(character)) return replacement(character, '0123456789');
			return character;
		})
		.join('');
}

function hashString(value: string) {
	let hash = 2166136261;
	for (const character of value) {
		hash ^= character.codePointAt(0) ?? 0;
		hash = Math.imul(hash, 16777619);
	}
	return hash >>> 0 || 1;
}

function getDisplayRounds(trek: Trek, rounds: TrekRound[]) {
	switch (trek.type) {
		case 'years':
			return sortRoundsByYear(rounds);
		case 'curated':
		case 'named':
		case 'public':
			return rounds;
	}
}

function hasRemainingRounds(trek: Trek, rounds: TrekRound[]) {
	switch (trek.type) {
		case 'years':
			return getRemainingYears(trek, rounds).length > 0;
		case 'curated':
			return getRemainingYears(trek, rounds).length > 0;
		case 'named':
			return rounds.some((round) => round.status === 'pending');
	}
}

function sortRoundsByYear(rounds: TrekRound[]) {
	return [...rounds].sort((left, right) => {
		const yearOrder = (left.year ?? 0) - (right.year ?? 0);

		return yearOrder === 0 ? left.position - right.position : yearOrder;
	});
}

function generateInviteCode() {
	return crypto.randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase();
}

function cleanOptional(value: string | null | undefined) {
	const cleaned = value?.trim();

	return cleaned ? cleaned : null;
}

async function lockTrek(tx: TrekTransaction, trekId: string) {
	const [trek] = await tx
		.select()
		.from(treks)
		.where(eq(treks.id, trekId))
		.for('update');
	if (!trek) {
		throw error(404, 'Trek not found.');
	}
	return trek;
}

async function lockCuratedTrek(tx: TrekTransaction, trekId: string) {
	const trek = await lockTrek(tx, trekId);
	switch (trek.type) {
		case 'curated':
			return trek;
		case 'years':
		case 'named':
		case 'public':
			throw error(404, 'Curated trek not found.');
	}
}

async function deleteUnusedNamedAlbum(tx: TrekTransaction, albumId: string) {
	await tx
		.delete(namedTrekAlbums)
		.where(
			and(
				eq(namedTrekAlbums.id, albumId),
				notExists(
					tx
						.select({ id: albumSelections.id })
						.from(albumSelections)
						.where(eq(albumSelections.namedAlbumId, albumId))
				)
			)
		);
}

async function deleteNamedPick(
	tx: TrekTransaction,
	roundId: string,
	userId: string
) {
	const [rating] = await tx
		.select({ id: ratings.id })
		.from(ratings)
		.where(eq(ratings.namedRoundId, roundId))
		.limit(1);
	if (rating) {
		throw new Error(
			'Album selections are locked after ratings begin in this round.'
		);
	}
	const [pick] = await tx
		.delete(albumSelections)
		.where(
			and(
				eq(albumSelections.roundId, roundId),
				eq(albumSelections.userId, userId)
			)
		)
		.returning({ namedAlbumId: albumSelections.namedAlbumId });
	if (pick?.namedAlbumId) {
		await deleteUnusedNamedAlbum(tx, pick.namedAlbumId);
	}
	return Boolean(pick);
}

/** Reuse ratings by album while still requiring one pick from every member. */
async function refreshNamedRound(
	tx: TrekTransaction,
	trekId: string,
	roundId: string
) {
	const [participants, picks] = await Promise.all([
		tx
			.select({ id: trekParticipants.userId })
			.from(trekParticipants)
			.where(eq(trekParticipants.trekId, trekId)),
		tx
			.select({ albumId: selectionAlbumId, userId: albumSelections.userId })
			.from(albumSelections)
			.where(eq(albumSelections.roundId, roundId))
	]);
	const participantIds = participants.map(({ id }) => id);
	const pickers = new Set(picks.map(({ userId }) => userId));
	let status: RoundStatus = 'selecting';
	if (
		participantIds.length > 0 &&
		participantIds.every((id) => pickers.has(id))
	) {
		const albumIds = new Set(picks.map(({ albumId }) => albumId));
		const [{ value: ratingCount }] = await tx
			.select({ value: count() })
			.from(ratings)
			.where(
				and(
					inArray(ratings.namedAlbumId, [...albumIds]),
					inArray(ratings.userId, participantIds)
				)
			);
		status =
			ratingCount === participantIds.length * albumIds.size
				? 'completed'
				: 'rating';
	}
	const completed = status === 'completed';
	await tx
		.update(trekRounds)
		.set({
			status,
			completedAt: completed ? new Date() : null,
			namedRatingParticipantIds: completed ? participantIds : null
		})
		.where(eq(trekRounds.id, roundId));
	if (
		completed &&
		!(await getRounds(trekId, tx)).some((round) => round.status === 'pending')
	) {
		await completeTrek(trekId, tx);
	}
}

async function getCuratedAlbums(trekId: string) {
	return db
		.select()
		.from(curatedAlbums)
		.where(eq(curatedAlbums.trekId, trekId))
		.orderBy(asc(curatedAlbums.position));
}

/** Caller holds the trek lock, so simultaneous final ratings cannot draw twice. */
async function advanceCuratedRound(tx: TrekTransaction, trek: Trek) {
	const rounds = await tx
		.select()
		.from(trekRounds)
		.where(eq(trekRounds.trekId, trek.id))
		.orderBy(asc(trekRounds.position));
	const active = rounds.find((round) => round.status !== 'completed');
	if (active) return active;
	const albums = await tx
		.select()
		.from(curatedAlbums)
		.where(eq(curatedAlbums.trekId, trek.id))
		.orderBy(asc(curatedAlbums.position));
	const drawn = new Set(rounds.map((round) => round.curatedAlbumId));
	const remaining = albums.filter((album) => !drawn.has(album.id));
	if (!remaining.length) {
		await tx
			.update(treks)
			.set({ status: 'completed', completedAt: new Date() })
			.where(eq(treks.id, trek.id));
		return null;
	}
	const album =
		trek.roundOrder === 'consecutive'
			? remaining[0]
			: remaining[Math.floor(Math.random() * remaining.length)];
	const [round] = await tx
		.insert(trekRounds)
		.values({
			trekId: trek.id,
			position: rounds.length + 1,
			curatedAlbumId: album.id,
			status: 'rating'
		})
		.returning();
	await tx.insert(albumSelections).values({
		roundId: round.id,
		userId: trek.createdBy,
		spotifyAlbumId: album.spotifyAlbumId,
		albumName: album.albumName,
		artistName: album.artistName,
		releaseDate: album.releaseDate,
		imageUrl: album.imageUrl,
		externalUrl: album.externalUrl
	});
	return round;
}

async function refreshCuratedRounds(tx: TrekTransaction, trek: Trek) {
	const participants = await tx
		.select({ userId: trekParticipants.userId })
		.from(trekParticipants)
		.where(eq(trekParticipants.trekId, trek.id));
	const rounds = await tx
		.select()
		.from(trekRounds)
		.where(eq(trekRounds.trekId, trek.id));
	const scores = await tx
		.select({ roundId: albumSelections.roundId, userId: ratings.userId })
		.from(ratings)
		.innerJoin(albumSelections, eq(ratings.selectionId, albumSelections.id))
		.innerJoin(trekRounds, eq(albumSelections.roundId, trekRounds.id))
		.where(eq(trekRounds.trekId, trek.id));
	for (const round of rounds) {
		const rated = new Set(
			scores
				.filter((score) => score.roundId === round.id)
				.map((score) => score.userId)
		);
		const completed =
			participants.length > 0 &&
			participants.every((participant) => rated.has(participant.userId));
		if (completed && round.status !== 'completed') {
			await tx
				.update(trekRounds)
				.set({ status: 'completed', completedAt: new Date() })
				.where(eq(trekRounds.id, round.id));
		}
	}
	await advanceCuratedRound(tx, trek);
}

export async function getConcludedAlbumRoundDetail(input: {
	trekId: string;
	userId: string;
	roundId: string;
}) {
	const trek = await getSimpleTrekDetail(input.trekId, input.userId);
	const [round] = await db
		.select()
		.from(trekRounds)
		.where(
			and(
				eq(trekRounds.id, input.roundId),
				eq(trekRounds.trekId, trek.id),
				eq(trekRounds.status, 'completed')
			)
		);
	if (!round) throw error(404, 'Concluded album round not found.');
	switch (trek.type) {
		case 'curated':
		case 'named':
			break;
		case 'years':
			throw error(404, 'Concluded album round not found.');
	}
	const selections = await getSelectionsForConcludedRound(round);
	const distinctAlbums = selections.filter(
		(selection) => !selection.sharesRoundRating
	);
	const scores = distinctAlbums.flatMap((selection) =>
		selection.ratings.map((rating) => rating.scoreTenth)
	);
	return {
		trek,
		round,
		selections,
		summary: {
			albumCount: distinctAlbums.length,
			ratingCount: scores.length,
			averageScore: scores.length
				? formatScore(
						scores.reduce((sum, score) => sum + score, 0) / scores.length
					)
				: null
		}
	};
}
