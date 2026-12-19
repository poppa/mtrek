import {
	getPersonalStats,
	listPublicTreks,
	listTreksForUser
} from '$lib/server/trek-service';
import { getAuthProviderStatus } from '../auth';
import type { PageServerLoad } from './$types';

/** Maximum number of Public Trek previews on the dashboard. */
const LATEST_PUBLIC_TREK_LIMIT = 3;

export const load: PageServerLoad = async (event) => {
	const session = await event.locals.auth();
	const userId = session?.user?.id;
	const [treks, personalStats, latestPublicTreks] = userId
		? await Promise.all([
				listTreksForUser(userId),
				getPersonalStats(userId),
				listPublicTreks('', LATEST_PUBLIC_TREK_LIMIT)
			])
		: [[], null, []];

	return {
		authProviders: getAuthProviderStatus(),
		treks,
		personalStats,
		latestPublicTreks
	};
};
