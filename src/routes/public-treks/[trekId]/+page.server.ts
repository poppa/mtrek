import { getAuthProviderStatus } from '../../../auth';
import { readString, requireUserId } from '$lib/server/session';
import {
	deleteTrek,
	getPublicTrekDetail,
	joinPublicTrek,
	parseScoreTenth,
	rateSelection
} from '$lib/server/trek-service';
import { fail, isHttpError, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

/** Load the public lineup and any details specific to the current listener. */
export const load: PageServerLoad = async ({ locals, params, setHeaders }) => {
	const session = await locals.auth();
	setHeaders({ 'cache-control': 'private, no-store' });
	return {
		...(await getPublicTrekDetail(params.trekId, session?.user?.id)),
		isSignedIn: Boolean(session?.user?.id),
		authProviders: getAuthProviderStatus()
	};
};

/** Handle explicit enrollment and Ratings from the Public Trek page. */
export const actions: Actions = {
	join: async (event) => {
		const userId = await requireUserId(event);
		await joinPublicTrek(event.params.trekId, userId);
		return { joined: true };
	},
	rate: async (event) => {
		const userId = await requireUserId(event);
		const formData = await event.request.formData();
		const selectionId = readString(formData, 'selectionId');
		const score = readString(formData, 'score');
		if (!score.trim()) {
			return fail(400, { actionError: 'Enter a Rating between 0 and 5.' });
		}
		try {
			await rateSelection({
				trekId: event.params.trekId,
				selectionId,
				userId,
				scoreTenth: parseScoreTenth(score),
				note: readString(formData, 'note')
			});
		} catch (cause) {
			if (isHttpError(cause)) {
				return fail(cause.status, { actionError: cause.body.message });
			}
			return fail(400, {
				actionError:
					cause instanceof Error ? cause.message : 'Could not save Rating.'
			});
		}
		return { savedRating: true };
	},
	deleteTrek: async (event) => {
		const userId = await requireUserId(event);
		const trekId = event.params.trekId;
		try {
			await getPublicTrekDetail(trekId);
			await deleteTrek({ trekId, userId });
		} catch (cause) {
			if (isHttpError(cause)) {
				return fail(cause.status, { actionError: cause.body.message });
			}
			throw cause;
		}
		throw redirect(303, '/');
	}
};
