export const AppName = 'SoundTrek';

/** Format that controls a Trek's album selection and progression rules. */
export type TrekType = 'years' | 'curated' | 'named' | 'public';

/** Identify the canonical details route for a Trek's format. */
export function getTrekPageRoute(type: TrekType) {
	return type === 'public' ? '/public-treks/[trekId]' : '/treks/[trekId]';
}

type TrekDateRange = {
	startYear: number | null;
	endYear: number | null;
};

/** Describe the Trek's format in a listing or header. */
export function getTrekTypeDescription(
	type: TrekType,
	{ startYear, endYear }: TrekDateRange
) {
	switch (type) {
		case 'years':
			return `${startYear}-${endYear}`;
		case 'curated':
			return 'Curated albums';
		case 'public':
			return 'Public Trek';
		case 'named':
			return 'Named rounds';
	}
}

/** Name the units counted in a Trek's progress. */
export function getTrekRoundUnit(type: TrekType, plural = false) {
	switch (type) {
		case 'years':
			return plural ? 'years' : 'year';
		case 'curated':
		case 'public':
			return plural ? 'albums' : 'album';
		case 'named':
			return plural ? 'rounds' : 'round';
	}
}

/** Label a completed Round's detail page for the Trek format. */
export function getConcludedRoundLabel(type: TrekType) {
	switch (type) {
		case 'years':
			return 'Concluded year';
		case 'curated':
		case 'public':
			return 'Concluded album';
		case 'named':
			return 'Concluded round';
	}
}

/** Describe what the listener will do after signing in to join. */
export function getJoinTrekMessage(type: TrekType) {
	switch (type) {
		case 'years':
			return 'Sign in to join this trek and pick albums when the year opens.';
		case 'curated':
			return 'Sign in to rate the curated albums together. You will also rate any albums drawn before you join.';
		case 'public':
			return 'Sign in to join this Trek and listen at your own pace.';
		case 'named':
			return 'Sign in to join this trek and pick albums when each round opens.';
	}
}

/** Identify the content and Round unit displayed for the Trek format. */
export function getTrekMode(type: TrekType) {
	switch (type) {
		case 'years':
			return {
				isYears: true,
				isCurated: false,
				isNamed: false,
				roundUnit: 'year'
			};
		case 'curated':
		case 'public':
			return {
				isYears: false,
				isCurated: true,
				isNamed: false,
				roundUnit: 'album'
			};
		case 'named':
			return {
				isYears: false,
				isCurated: false,
				isNamed: true,
				roundUnit: 'round'
			};
	}
}
