import { requireUserId } from '$lib/server/session';
import { listPublicTreks } from '$lib/server/trek-service';
import type { PageServerLoad } from './$types';

/** Load the Public Treks directory for signed-in listeners. */
export const load: PageServerLoad = async (event) => {
	await requireUserId(event);
	const query = event.url.searchParams.get('q')?.trim() ?? '';
	return { query, treks: await listPublicTreks(query) };
};
