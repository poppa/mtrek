import {
	readString,
	requireTrekParam,
	requireUserId
} from '$lib/server/session';
import { hasSpotifySearchConfig } from '$lib/server/spotify';
import {
	advanceTrek,
	deleteOwnSelection,
	deleteTrek,
	getTrekDetail,
	parseScoreTenth,
	rateSelection,
	removeParticipant,
	selectAlbum
} from '$lib/server/trek-service';
import { fail, redirect, type Actions } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	const userId = await requireUserId(event);
	const trekId = requireTrekParam(event.params.trekId);

	return {
		...(await getTrekDetail(trekId, userId)),
		spotifySearchConfigured: hasSpotifySearchConfig()
	};
};

export const actions: Actions = {
	selectAlbum: async (event) => {
		const userId = await requireUserId(event);
		const trekId = requireTrekParam(event.params.trekId);
		const formData = await event.request.formData();
		const album = {
			spotifyAlbumId: readString(formData, 'spotifyAlbumId'),
			albumName: readString(formData, 'albumName'),
			artistName: readString(formData, 'artistName'),
			releaseDate: readString(formData, 'releaseDate'),
			imageUrl: readString(formData, 'imageUrl'),
			externalUrl: readString(formData, 'externalUrl')
		};
		const decision = readString(formData, 'duplicateDecision');
		const aliasAlbumId = readString(formData, 'aliasAlbumId');
		if (decision === 'choose-another') {
			return { albumDraft: album };
		}

		try {
			const result = await selectAlbum(trekId, userId, album, {
				roundId: readString(formData, 'roundId'),
				duplicate: aliasAlbumId
					? { kind: 'link', albumId: aliasAlbumId }
					: decision === 'separate'
						? { kind: 'separate' }
						: undefined
			});
			if (result) {
				return fail(409, {
					duplicateAlbum: { ...result, album },
					albumDraft: album
				});
			}
		} catch (selectError) {
			return fail(400, {
				albumDraft: album,
				actionError:
					selectError instanceof Error
						? selectError.message
						: 'Could not save album.'
			});
		}

		return { savedAlbum: true };
	},

	deleteSelection: async (event) => {
		const userId = await requireUserId(event);
		const trekId = requireTrekParam(event.params.trekId);
		const formData = await event.request.formData();

		try {
			await deleteOwnSelection({
				trekId,
				userId,
				roundId: readString(formData, 'roundId')
			});
		} catch (deleteError) {
			return fail(400, {
				actionError:
					deleteError instanceof Error
						? deleteError.message
						: 'Could not delete album selection.'
			});
		}

		return { deletedSelection: true };
	},

	rateAlbum: async (event) => {
		const userId = await requireUserId(event);
		const trekId = requireTrekParam(event.params.trekId);
		const formData = await event.request.formData();

		try {
			await rateSelection({
				trekId,
				userId,
				selectionId: readString(formData, 'selectionId'),
				scoreTenth: parseScoreTenth(formData.get('score')),
				note: readString(formData, 'note')
			});
		} catch (ratingError) {
			return fail(400, {
				actionError:
					ratingError instanceof Error
						? ratingError.message
						: 'Could not save rating.'
			});
		}

		return { savedRating: true };
	},

	advance: async (event) => {
		const userId = await requireUserId(event);
		const trekId = requireTrekParam(event.params.trekId);

		try {
			await advanceTrek(trekId, userId);
		} catch (advanceError) {
			return fail(400, {
				actionError:
					advanceError instanceof Error
						? advanceError.message
						: 'Could not start the next round.'
			});
		}

		return { advanced: true };
	},

	removeParticipant: async (event) => {
		const ownerId = await requireUserId(event);
		const trekId = requireTrekParam(event.params.trekId);
		const formData = await event.request.formData();

		try {
			await removeParticipant({
				trekId,
				ownerId,
				participantId: readString(formData, 'participantId')
			});
		} catch (removeError) {
			return fail(400, {
				actionError:
					removeError instanceof Error
						? removeError.message
						: 'Could not remove participant.'
			});
		}

		return { removedParticipant: true };
	},

	deleteTrek: async (event) => {
		const userId = await requireUserId(event);
		const trekId = requireTrekParam(event.params.trekId);

		try {
			await deleteTrek({ trekId, userId });
		} catch (deleteError) {
			return fail(400, {
				actionError:
					deleteError instanceof Error
						? deleteError.message
						: 'Could not delete trek.'
			});
		}

		throw redirect(303, '/');
	}
};
