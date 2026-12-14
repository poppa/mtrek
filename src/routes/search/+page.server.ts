import { requireUserId } from '$lib/server/session';
import {
	listAlbumSearchListeners,
	listAlbumSearchTreks,
	searchAlbumPicks
} from '$lib/server/trek-service';
import type { PageServerLoad } from './$types';

/** Number of album picks shown on each results page. */
const SEARCH_RESULTS_PER_PAGE = 20;

/** Loads album search results for the current listener. */
export const load: PageServerLoad = async (event) => {
	const viewerId = await requireUserId(event);
	const query = event.url.searchParams.get('q')?.trim() ?? '';
	const trekId = event.url.searchParams.get('trekId') || undefined;
	const addedById = event.url.searchParams.get('addedBy') || undefined;
	const page = Number(event.url.searchParams.get('page') ?? 1);
	const [treks, listeners, results] = await Promise.all([
		listAlbumSearchTreks(viewerId),
		listAlbumSearchListeners(viewerId, trekId),
		searchAlbumPicks({
			viewerId,
			query,
			trekId,
			addedById,
			page,
			limit: SEARCH_RESULTS_PER_PAGE
		})
	]);

	return {
		query,
		trekId,
		treks,
		addedById,
		listeners,
		...results
	};
};
