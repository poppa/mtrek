import type { AlbumInput } from '$lib/curated-albums';

type MatchReason = 'spotify' | 'url' | 'metadata' | 'edition' | 'typo';

const MATCH_PRIORITY: Record<MatchReason, number> = {
	spotify: 5,
	url: 4,
	metadata: 3,
	edition: 2,
	typo: 1
};
const MIN_TYPO_LENGTH = 5;
const EDITION_SUFFIX =
	/\s*(?:[([]\s*|[-–—]\s*)(?:(?:super\s+)?deluxe(?:\s+edition)?|expanded(?:\s+edition)?|(?:(?:\d{4}|\d+(?:st|nd|rd|th)\s+anniversary)\s+)?remaster(?:ed)?|\d+(?:st|nd|rd|th)\s+anniversary(?:\s+edition)?)\s*[)\]]?\s*$/iu;

/** Suggested match and the metadata that lets a picker recognize it. */
export type AlbumMatch = {
	albumId: string;
	albumName: string;
	artistName: string;
	releaseDate: string | null;
	roundName: string | null;
	reason: MatchReason;
};

type MatchCandidate = AlbumInput & {
	albumId: string;
	roundName: string | null;
};

/** Find the strongest match for each distinct album, in confidence order. */
export function findAlbumMatches(
	input: AlbumInput,
	candidates: MatchCandidate[]
): AlbumMatch[] {
	const incoming = prepareAlbum(input);
	const prepared = candidates.map((candidate) => ({
		candidate,
		album: prepareAlbum(candidate)
	}));
	const exactMatches = prepared.flatMap(({ candidate, album }) => {
		const reason = matchIdentity(incoming, album);
		return reason ? [{ candidate, reason }] : [];
	});
	const matches =
		exactMatches.length > 0
			? exactMatches
			: prepared.flatMap(({ candidate, album }) => {
					const reason = matchMetadata(incoming, album);
					return reason ? [{ candidate, reason }] : [];
				});
	return strongestMatches(matches);
}

function strongestMatches(
	candidates: { candidate: MatchCandidate; reason: MatchReason }[]
) {
	const matches = new Map<string, AlbumMatch>();

	for (const { candidate, reason } of candidates) {
		const previous = matches.get(candidate.albumId);
		if (previous && MATCH_PRIORITY[previous.reason] >= MATCH_PRIORITY[reason]) {
			continue;
		}
		matches.set(candidate.albumId, {
			albumId: candidate.albumId,
			albumName: candidate.albumName,
			artistName: candidate.artistName,
			releaseDate: candidate.releaseDate ?? null,
			roundName: candidate.roundName,
			reason
		});
	}

	return [...matches.values()].sort(
		(left, right) => MATCH_PRIORITY[right.reason] - MATCH_PRIORITY[left.reason]
	);
}

function prepareAlbum(input: AlbumInput) {
	const url = parseAlbumUrl(input.externalUrl);
	const spotifyIdFromUrl =
		url?.hostname === 'open.spotify.com'
			? /^\/(?:intl-[a-z-]+\/)?album\/([a-z0-9]+)\/?$/i.exec(url.pathname)?.[1]
			: null;

	return {
		spotifyId: input.spotifyAlbumId?.trim() || spotifyIdFromUrl,
		url: url?.href,
		artist: normalize(input.artistName),
		title: normalize(input.albumName),
		baseTitle: normalize(input.albumName.trim().replace(EDITION_SUFFIX, ''))
	};
}

function matchIdentity(
	incoming: ReturnType<typeof prepareAlbum>,
	existing: ReturnType<typeof prepareAlbum>
): MatchReason | null {
	if (incoming.spotifyId && incoming.spotifyId === existing.spotifyId) {
		return 'spotify';
	}
	if (incoming.url && incoming.url === existing.url) {
		return 'url';
	}
	return null;
}

function matchMetadata(
	incoming: ReturnType<typeof prepareAlbum>,
	existing: ReturnType<typeof prepareAlbum>
): MatchReason | null {
	const sameArtist =
		incoming.artist !== '' && incoming.artist === existing.artist;
	const sameTitle = incoming.title !== '' && incoming.title === existing.title;
	if (sameArtist && sameTitle) {
		return 'metadata';
	}
	if (
		sameArtist &&
		incoming.baseTitle &&
		incoming.baseTitle === existing.baseTitle
	) {
		return 'edition';
	}
	if (
		(sameArtist && differsByOneEdit(incoming.title, existing.title)) ||
		(sameTitle && differsByOneEdit(incoming.artist, existing.artist))
	) {
		return 'typo';
	}
	return null;
}

function parseAlbumUrl(value: string | null | undefined) {
	if (!value) {
		return null;
	}
	try {
		const url = new URL(value.trim());
		if (url.protocol !== 'https:' && url.protocol !== 'http:') {
			return null;
		}
		for (const key of [...url.searchParams.keys()]) {
			if (
				key.startsWith('utm_') ||
				(url.hostname === 'open.spotify.com' && key === 'si')
			) {
				url.searchParams.delete(key);
			}
		}
		url.searchParams.sort();
		return url;
	} catch {
		return null;
	}
}

function normalize(value: string) {
	return value
		.normalize('NFKC')
		.toLowerCase()
		.normalize('NFD')
		.replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
		.normalize('NFC')
		.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
		.trim();
}

/** One insertion, deletion, substitution, or adjacent transposition on a long enough name. */
function differsByOneEdit(left: string, right: string) {
	const leftChars = [...left];
	const rightChars = [...right];
	const [shorter, longer] =
		leftChars.length <= rightChars.length
			? [leftChars, rightChars]
			: [rightChars, leftChars];
	if (
		shorter.length < MIN_TYPO_LENGTH ||
		longer.length - shorter.length > 1 ||
		!(/\p{L}/u.test(left) && /\p{L}/u.test(right))
	) {
		return false;
	}

	const mismatch = longer.findIndex(
		(character, index) => character !== shorter[index]
	);
	if (mismatch === -1) {
		return false;
	}
	const rest = longer.slice(mismatch + 1).join('');
	if (longer.length > shorter.length) {
		return rest === shorter.slice(mismatch).join('');
	}
	return (
		rest === shorter.slice(mismatch + 1).join('') ||
		(longer[mismatch] === shorter[mismatch + 1] &&
			longer[mismatch + 1] === shorter[mismatch] &&
			longer.slice(mismatch + 2).join('') ===
				shorter.slice(mismatch + 2).join(''))
	);
}
