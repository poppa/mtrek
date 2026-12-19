import { resolve } from '$app/paths';
import { parseNamedRounds } from '$lib/named-rounds';
import { getTrekPageRoute } from '$lib/trek-types';
import { readString, requireUserId } from '$lib/server/session';
import { hasSpotifySearchConfig } from '$lib/server/spotify';
import {
	createTrek,
	getLastConcludedYear,
	parseBoundedYear
} from '$lib/server/trek-service';
import { fail, redirect, type Actions } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	await requireUserId(event);
	return {
		spotifySearchConfigured: hasSpotifySearchConfig(),
		lastConcludedYear: getLastConcludedYear()
	};
};

export const actions: Actions = {
	createTrek: async (event) => {
		const userId = await requireUserId(event);
		const formData = await event.request.formData();
		const name = readString(formData, 'name');
		const description = readString(formData, 'description');
		const type = readString(formData, 'type') || 'years';
		const roundOrder = readString(formData, 'roundOrder') || 'random';
		const albums = readString(formData, 'albums');
		const secret = readString(formData, 'secret') === 'on';
		const rounds = readString(formData, 'rounds');
		let trekId: string;

		try {
			if (
				type !== 'years' &&
				type !== 'curated' &&
				type !== 'named' &&
				type !== 'public'
			) {
				throw new Error('Invalid trek type.');
			}
			if (roundOrder !== 'random' && roundOrder !== 'consecutive')
				throw new Error('Invalid round order.');
			switch (type) {
				case 'years':
					trekId = await createTrek({
						name,
						description,
						startYear: parseBoundedYear(
							formData.get('startYear'),
							'Start year'
						),
						endYear: parseBoundedYear(formData.get('endYear'), 'End year'),
						userId,
						roundOrder
					});
					break;
				case 'curated':
					trekId = await createTrek({
						name,
						description,
						userId,
						type,
						roundOrder,
						secret,
						albums: JSON.parse(albums || '[]')
					});
					break;
				case 'public':
					trekId = await createTrek({
						name,
						description,
						userId,
						type,
						albums: JSON.parse(albums || '[]')
					});
					break;
				case 'named':
					trekId = await createTrek({
						name,
						description,
						userId,
						type,
						roundOrder,
						rounds: parseNamedRounds(JSON.parse(rounds || '[]'))
					});
					break;
			}
		} catch (createError) {
			return fail(400, {
				createError:
					createError instanceof Error
						? createError.message
						: 'Could not create trek.',
				values: {
					name,
					description,
					type,
					roundOrder,
					secret: String(secret),
					albums,
					rounds,
					startYear: readString(formData, 'startYear'),
					endYear: readString(formData, 'endYear')
				}
			});
		}

		throw redirect(303, resolve(getTrekPageRoute(type), { trekId }));
	}
};
