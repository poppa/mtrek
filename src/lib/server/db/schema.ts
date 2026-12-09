import type { AdapterAccountType } from '@auth/core/adapters';
import type { TrekType } from '$lib/trek-types';
import { relations, sql } from 'drizzle-orm';
import {
	boolean,
	check,
	index,
	integer,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uniqueIndex
} from 'drizzle-orm/pg-core';

export type { TrekType } from '$lib/trek-types';
export type TrekStatus = 'active' | 'completed';
export type RoundOrder = 'random' | 'consecutive';
export type ParticipantRole = 'owner' | 'participant';
export type RoundStatus = 'pending' | 'selecting' | 'rating' | 'completed';

const usersTable = pgTable('user', {
	id: text('id')
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID()),
	name: text('name'),
	email: text('email').unique(),
	emailVerified: timestamp('emailVerified', { mode: 'date' }),
	image: text('image')
});

export const users = usersTable.enableRLS();

const accountsTable = pgTable(
	'account',
	{
		userId: text('userId')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		type: text('type').$type<AdapterAccountType>().notNull(),
		provider: text('provider').notNull(),
		providerAccountId: text('providerAccountId').notNull(),
		refresh_token: text('refresh_token'),
		access_token: text('access_token'),
		expires_at: integer('expires_at'),
		token_type: text('token_type'),
		scope: text('scope'),
		id_token: text('id_token'),
		session_state: text('session_state')
	},
	(account) => ({
		compositePk: primaryKey({
			columns: [account.provider, account.providerAccountId]
		}),
		userIdIdx: index('account_user_id_idx').on(account.userId)
	})
);

export const accounts = accountsTable.enableRLS();

const sessionsTable = pgTable(
	'session',
	{
		sessionToken: text('sessionToken').primaryKey(),
		userId: text('userId')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		expires: timestamp('expires', { mode: 'date' }).notNull()
	},
	(session) => ({
		userIdIdx: index('session_user_id_idx').on(session.userId)
	})
);

export const sessions = sessionsTable.enableRLS();

const verificationTokensTable = pgTable(
	'verificationToken',
	{
		identifier: text('identifier').notNull(),
		token: text('token').notNull(),
		expires: timestamp('expires', { mode: 'date' }).notNull()
	},
	(verificationToken) => ({
		compositePk: primaryKey({
			columns: [verificationToken.identifier, verificationToken.token]
		})
	})
);

export const verificationTokens = verificationTokensTable.enableRLS();

const authenticatorsTable = pgTable(
	'authenticator',
	{
		credentialID: text('credentialID').notNull().unique(),
		userId: text('userId')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		providerAccountId: text('providerAccountId').notNull(),
		credentialPublicKey: text('credentialPublicKey').notNull(),
		counter: integer('counter').notNull(),
		credentialDeviceType: text('credentialDeviceType').notNull(),
		credentialBackedUp: boolean('credentialBackedUp').notNull(),
		transports: text('transports')
	},
	(authenticator) => ({
		compositePk: primaryKey({
			columns: [authenticator.userId, authenticator.credentialID]
		})
	})
);

export const authenticators = authenticatorsTable.enableRLS();

export const authAdapterTables = {
	usersTable,
	accountsTable,
	sessionsTable,
	verificationTokensTable,
	authenticatorsTable
};

export const treks = pgTable(
	'trek',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		name: text('name').notNull(),
		description: text('description'),
		type: text('type').$type<TrekType>().notNull().default('years'),
		startYear: integer('startYear'),
		endYear: integer('endYear'),
		status: text('status').$type<TrekStatus>().notNull().default('active'),
		secret: boolean('secret').notNull().default(false),
		roundOrder: text('roundOrder')
			.$type<RoundOrder>()
			.notNull()
			.default('random'),
		inviteCode: text('inviteCode').notNull(),
		createdBy: text('createdBy')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		createdAt: timestamp('createdAt', { mode: 'date' }).notNull().defaultNow(),
		completedAt: timestamp('completedAt', { mode: 'date' })
	},
	(trek) => ({
		inviteCodeIdx: uniqueIndex('trek_invite_code_idx').on(trek.inviteCode),
		createdByIdx: index('trek_created_by_idx').on(trek.createdBy)
	})
).enableRLS();

export const trekParticipants = pgTable(
	'trek_participant',
	{
		trekId: text('trekId')
			.notNull()
			.references(() => treks.id, { onDelete: 'cascade' }),
		userId: text('userId')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		role: text('role')
			.$type<ParticipantRole>()
			.notNull()
			.default('participant'),
		joinedAt: timestamp('joinedAt', { mode: 'date' }).notNull().defaultNow()
	},
	(participant) => ({
		compositePk: primaryKey({
			columns: [participant.trekId, participant.userId]
		}),
		userIdIdx: index('trek_participant_user_id_idx').on(participant.userId)
	})
).enableRLS();

export const curatedAlbums = pgTable(
	'curated_album',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		trekId: text('trekId')
			.notNull()
			.references(() => treks.id, { onDelete: 'cascade' }),
		position: integer('position').notNull(),
		spotifyAlbumId: text('spotifyAlbumId'),
		albumName: text('albumName').notNull(),
		artistName: text('artistName').notNull(),
		releaseDate: text('releaseDate'),
		imageUrl: text('imageUrl'),
		externalUrl: text('externalUrl')
	},
	(album) => ({
		trekPositionIdx: uniqueIndex('curated_album_trek_position_idx').on(
			album.trekId,
			album.position
		),
		trekSpotifyIdx: uniqueIndex('curated_album_trek_spotify_idx').on(
			album.trekId,
			album.spotifyAlbumId
		)
	})
).enableRLS();

export const trekRounds = pgTable(
	'trek_round',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		trekId: text('trekId')
			.notNull()
			.references(() => treks.id, { onDelete: 'cascade' }),
		position: integer('position').notNull(),
		year: integer('year'),
		name: text('name'),
		description: text('description'),
		curatedAlbumId: text('curatedAlbumId').references(() => curatedAlbums.id),
		status: text('status').$type<RoundStatus>().notNull().default('selecting'),
		createdAt: timestamp('createdAt', { mode: 'date' }).notNull().defaultNow(),
		completedAt: timestamp('completedAt', { mode: 'date' }),
		namedRatingParticipantIds: text('namedRatingParticipantIds').array()
	},
	(round) => ({
		curatedAlbumIdx: uniqueIndex('trek_round_curated_album_idx').on(
			round.curatedAlbumId
		),
		trekYearIdx: uniqueIndex('trek_round_trek_year_idx').on(
			round.trekId,
			round.year
		),
		trekPositionIdx: uniqueIndex('trek_round_trek_position_idx').on(
			round.trekId,
			round.position
		),
		trekIdIdx: index('trek_round_trek_id_idx').on(round.trekId)
	})
).enableRLS();

/** A named Trek's album identity, independent of any participant's pick. */
export const namedTrekAlbums = pgTable(
	'named_trek_album',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		trekId: text('trekId')
			.notNull()
			.references(() => treks.id, { onDelete: 'cascade' })
	},
	(album) => ({
		trekIdIdx: index('named_trek_album_trek_id_idx').on(album.trekId)
	})
).enableRLS();

export const albumSelections = pgTable(
	'album_selection',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		roundId: text('roundId')
			.notNull()
			.references(() => trekRounds.id, { onDelete: 'cascade' }),
		userId: text('userId')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		namedAlbumId: text('namedAlbumId').references(() => namedTrekAlbums.id),
		spotifyAlbumId: text('spotifyAlbumId'),
		albumName: text('albumName').notNull(),
		artistName: text('artistName').notNull(),
		releaseDate: text('releaseDate'),
		imageUrl: text('imageUrl'),
		externalUrl: text('externalUrl'),
		createdAt: timestamp('createdAt', { mode: 'date' }).notNull().defaultNow()
	},
	(selection) => ({
		roundUserIdx: uniqueIndex('album_selection_round_user_idx').on(
			selection.roundId,
			selection.userId
		),
		roundIdIdx: index('album_selection_round_id_idx').on(selection.roundId),
		userIdIdx: index('album_selection_user_id_idx').on(selection.userId),
		namedAlbumIdIdx: index('album_selection_named_album_id_idx').on(
			selection.namedAlbumId
		)
	})
).enableRLS();

export const ratings = pgTable(
	'rating',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		selectionId: text('selectionId').references(() => albumSelections.id, {
			onDelete: 'cascade'
		}),
		namedAlbumId: text('namedAlbumId').references(() => namedTrekAlbums.id, {
			onDelete: 'cascade'
		}),
		namedRoundId: text('namedRoundId').references(() => trekRounds.id, {
			onDelete: 'cascade'
		}),
		userId: text('userId')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		scoreTenth: integer('scoreTenth').notNull(),
		note: text('note'),
		createdAt: timestamp('createdAt', { mode: 'date' }).notNull().defaultNow(),
		updatedAt: timestamp('updatedAt', { mode: 'date' }).notNull().defaultNow()
	},
	(rating) => ({
		selectionUserIdx: uniqueIndex('rating_selection_user_idx').on(
			rating.selectionId,
			rating.userId
		),
		selectionIdIdx: index('rating_selection_id_idx').on(rating.selectionId),
		userIdIdx: index('rating_user_id_idx').on(rating.userId),
		namedAlbumUserIdx: uniqueIndex('rating_named_album_user_idx').on(
			rating.namedAlbumId,
			rating.userId
		),
		namedRoundIdIdx: index('rating_named_round_id_idx').on(rating.namedRoundId),
		albumTarget: check(
			'rating_album_target',
			sql`(${rating.selectionId} is not null and ${rating.namedAlbumId} is null and ${rating.namedRoundId} is null)
				or (${rating.selectionId} is null and ${rating.namedAlbumId} is not null and ${rating.namedRoundId} is not null)`
		)
	})
).enableRLS();

export const usersRelations = relations(users, ({ many }) => ({
	treks: many(treks),
	participants: many(trekParticipants),
	selections: many(albumSelections),
	ratings: many(ratings)
}));

export const treksRelations = relations(treks, ({ one, many }) => ({
	creator: one(users, {
		fields: [treks.createdBy],
		references: [users.id]
	}),
	participants: many(trekParticipants),
	rounds: many(trekRounds)
}));

export const trekParticipantsRelations = relations(
	trekParticipants,
	({ one }) => ({
		trek: one(treks, {
			fields: [trekParticipants.trekId],
			references: [treks.id]
		}),
		user: one(users, {
			fields: [trekParticipants.userId],
			references: [users.id]
		})
	})
);

export const trekRoundsRelations = relations(trekRounds, ({ one, many }) => ({
	trek: one(treks, {
		fields: [trekRounds.trekId],
		references: [treks.id]
	}),
	selections: many(albumSelections)
}));

export const albumSelectionsRelations = relations(
	albumSelections,
	({ one, many }) => ({
		round: one(trekRounds, {
			fields: [albumSelections.roundId],
			references: [trekRounds.id]
		}),
		user: one(users, {
			fields: [albumSelections.userId],
			references: [users.id]
		}),
		ratings: many(ratings)
	})
);

export const ratingsRelations = relations(ratings, ({ one }) => ({
	selection: one(albumSelections, {
		fields: [ratings.selectionId],
		references: [albumSelections.id]
	}),
	user: one(users, {
		fields: [ratings.userId],
		references: [users.id]
	})
}));
