<script lang="ts">
	import { resolve } from '$app/paths';
	import { enhance } from '$lib/form-enhance';
	import AlbumCard from '$lib/components/AlbumCard.svelte';
	import {
		CalendarDays,
		ChevronsRight,
		CircleCheck,
		Copy,
		Disc3,
		ExternalLink,
		Link,
		Music2,
		Pencil,
		Search,
		Shuffle,
		Star,
		Trash2,
		UserMinus,
		Users
	} from '@lucide/svelte';
	import type { ActionData, PageData } from './$types';
	import RankedAlbum from '$lib/components/RankedAlbum.svelte';
	import RankedYear from '$lib/components/RankedYear.svelte';
	import { AppName, getTrekMode } from '$lib/trek-types';

	type AlbumSearchResult = {
		spotifyAlbumId: string;
		albumName: string;
		artistName: string;
		releaseDate: string | null;
		imageUrl: string | null;
		externalUrl: string | null;
	};

	type SearchPayload = {
		configured?: boolean;
		albums?: AlbumSearchResult[];
		message?: string;
	};

	let { data, form }: { data: PageData; form: ActionData } = $props();

	let query = $state('');
	let results = $state<AlbumSearchResult[]>([]);
	let isSearching = $state(false);
	let searchMessage = $state('');

	const trekMode = $derived(getTrekMode(data.trek.type));
	const isYears = $derived(trekMode.isYears);
	const isCurated = $derived(trekMode.isCurated);
	const isNamed = $derived(trekMode.isNamed);
	const roundUnit = $derived(trekMode.roundUnit);
	const nextRoundLabel = $derived(
		data.trek.roundOrder === 'consecutive'
			? `Start next ${roundUnit}`
			: `Randomize ${roundUnit}`
	);
	const invitePath = $derived(`/join/${data.trek.inviteCode}`);
	let inviteCopied = $state(false);
	const waitingSelections = $derived(
		Math.max(data.progress.participantCount - data.progress.selectionCount, 0)
	);
	const remainingRatings = $derived(
		Math.max(data.progress.requiredRatingCount - data.progress.ratingCount, 0)
	);
	const isOwner = $derived(data.membership.role === 'owner');
	const canDeleteSelection = $derived(
		!isCurated && Boolean(data.mySelection) && !data.progress.selectionsLocked
	);
	const duplicateAlbum = $derived(
		form?.duplicateAlbum?.roundId === data.currentRound?.id
			? form?.duplicateAlbum
			: null
	);
	let duplicateNoticeHeading = $state<HTMLHeadingElement>();
	$effect(() => {
		if (duplicateAlbum && duplicateNoticeHeading) {
			duplicateNoticeHeading.focus({ preventScroll: true });
			duplicateNoticeHeading.scrollIntoView({ block: 'center' });
		}
	});

	const manualDraft = $derived(
		form?.albumDraft?.spotifyAlbumId ? null : form?.albumDraft
	);
	const matchReasons = {
		spotify: 'Same Spotify album',
		url: 'Same album link',
		metadata: 'Same artist and title',
		edition: 'Possible alternate edition',
		typo: 'Similar artist and title'
	};

	async function copyInviteLink() {
		await navigator.clipboard.writeText(
			new URL(invitePath, window.location.origin).href
		);
		inviteCopied = true;
	}

	async function searchAlbums(event: SubmitEvent) {
		event.preventDefault();

		if (!data.currentRound) return;

		isSearching = true;
		searchMessage = '';
		results = [];

		const params = new URLSearchParams({
			q: query,
			...(data.currentRound.year
				? { year: String(data.currentRound.year) }
				: {})
		});

		try {
			const response = await fetch(`/api/spotify/search?${params.toString()}`);
			const payload = (await response.json()) as SearchPayload;

			if (!response.ok) {
				searchMessage = payload.message ?? 'Spotify search failed.';
				return;
			}

			if (!payload.configured) {
				searchMessage =
					'Spotify search is not configured. Manual entry is available.';
				return;
			}

			results = payload.albums ?? [];
			searchMessage =
				results.length === 0 ? 'No albums found for that search.' : '';
		} catch {
			searchMessage = 'Spotify search failed.';
		} finally {
			isSearching = false;
		}
	}

	let manageTrekCollapsed = $state(true);
	let expandedNoteSelectionId = $state<string>();
</script>

<svelte:head>
	<title>{data.trek.name} · {AppName}</title>
</svelte:head>

<section class="page stack">
	<div class="content-frame">
		<div class="trek-hero">
			<div class="trek-title">
				<p class="eyebrow">Music trek</p>
				<h1>{data.trek.name}</h1>
				<div class="meta-row">
					<span
						><CalendarDays size={16} />
						{isCurated
							? 'Curated albums'
							: isNamed
								? 'Named rounds'
								: `${data.trek.startYear}-${data.trek.endYear}`}</span
					>
					<span
						><Users size={16} />
						{data.progress.participantCount} participants</span
					>
					<span
						><Disc3 size={16} />
						{data.progress.completedYears}/{data.progress.totalYears}
						{roundUnit}s</span
					>
					<span class:success={data.trek.status === 'completed'} class="badge"
						>{data.trek.status}</span
					>
				</div>
				{#if data.trek.description}
					<p class="lead whitespace-pre-wrap">{data.trek.description}</p>
				{/if}
			</div>

			<button
				type="button"
				class="invite-box"
				onclick={copyInviteLink}
				aria-label="Copy invite link"
			>
				<div class="inline-row">
					{#if inviteCopied}
						<CircleCheck size={16} />
						<strong>Invite copied</strong>
					{:else}
						<Link size={16} />
						<strong>Invite</strong>
					{/if}
					<Copy size={16} class="copy-icon" />
				</div>
				<code>{invitePath}</code>
			</button>
		</div>

		{#if form?.actionError}
			<p class="form-error alert">{form.actionError}</p>
		{/if}

		<div class="workspace-grid">
			<div class="stack">
				<section class="panel">
					<div class="panel-body stack">
						<div class="panel-header">
							<div>
								<h2>
									{#if data.currentRound}
										{isCurated
											? (data.selections[0]?.albumName ?? 'Album round')
											: isNamed
												? data.currentRound.name
												: data.currentRound.year}
									{:else if data.trek.status === 'completed'}
										Trek complete
									{:else}
										Ready for next {roundUnit}
									{/if}
								</h2>
								{#if data.currentRound}
									<p class="footer-note">
										Round {data.currentRound.position} · {data.currentRound
											.status}
									</p>
									{#if data.currentRound.description}
										<p class="footer-note">{data.currentRound.description}</p>
									{/if}
								{/if}
							</div>

							{#if data.progress.canAdvance}
								<form method="post" action="?/advance" use:enhance>
									<button class="button primary" type="submit">
										<Shuffle size={18} />
										<span>{nextRoundLabel}</span>
									</button>
								</form>
							{/if}
						</div>

						{#if data.currentRound?.status === 'selecting'}
							<div class="notice alert">
								{#if waitingSelections === 0}
									All albums are in. Ratings will open automatically.
								{:else}
									Waiting for {waitingSelections} more album selection{waitingSelections ===
									1
										? ''
										: 's'}.
								{/if}
							</div>

							{#if data.mySelection}
								<AlbumCard album={data.mySelection}>
									<div class="album-actions">
										<span class="badge violet">Your pick</span>
										{#if canDeleteSelection}
											<form
												method="post"
												action="?/deleteSelection"
												use:enhance
											>
												<input
													type="hidden"
													name="roundId"
													value={data.currentRound.id}
												/>
												<button class="button danger small" type="submit">
													<Trash2 size={15} />
													<span>Delete pick</span>
												</button>
											</form>
										{/if}
									</div>
								</AlbumCard>
							{:else}
								{#if duplicateAlbum}
									<form
										class="notice alert stack"
										method="post"
										action="?/selectAlbum"
										use:enhance
									>
										<input
											type="hidden"
											name="roundId"
											value={duplicateAlbum.roundId}
										/>
										{#each Object.entries(duplicateAlbum.album) as [name, value] (name)}
											<input type="hidden" {name} {value} />
										{/each}
										<h3 bind:this={duplicateNoticeHeading} tabindex="-1">
											Possible duplicate
										</h3>
										<p>
											<strong>{duplicateAlbum.album.albumName}</strong> by {duplicateAlbum
												.album.artistName}. Link this pick to reuse the existing
											album’s ratings.
										</p>
										{#each duplicateAlbum.matches as match (match.albumId)}
											<div class="album-actions">
												<p>
													<strong>{match.albumName}</strong> by {match.artistName}
													{#if match.releaseDate}
														· {match.releaseDate}{/if}
													{#if match.roundName}
														· {match.roundName}{/if}
													<br />{matchReasons[match.reason]}
												</p>
												<button
													class="button primary"
													type="submit"
													name="aliasAlbumId"
													value={match.albumId}>Link to existing album</button
												>
											</div>
										{/each}
										<div class="album-actions">
											<button
												class="button"
												type="submit"
												name="duplicateDecision"
												value="separate"
											>
												Add as separate album
											</button>
											<button
												class="button ghost"
												type="submit"
												name="duplicateDecision"
												value="choose-another"
											>
												Choose another album
											</button>
										</div>
									</form>
								{/if}
								<div class="stack">
									<div class="section-header">
										<h3>Find an album</h3>
										<span
											class:notice={!data.spotifySearchConfigured}
											class="badge"
										>
											{data.spotifySearchConfigured
												? 'Spotify ready'
												: 'Manual mode'}
										</span>
									</div>

									<form
										class="form-grid search"
										onsubmit={searchAlbums}
										aria-busy={isSearching}
									>
										<div class="field">
											<label for="album-search">Album or artist</label>
											<input
												id="album-search"
												bind:value={query}
												autocomplete="off"
												placeholder="Search Spotify"
												disabled={!data.spotifySearchConfigured}
											/>
										</div>
										<button
											class="button"
											type="submit"
											disabled={!data.spotifySearchConfigured || isSearching}
										>
											<Search size={18} />
											<span>{isSearching ? 'Searching' : 'Search'}</span>
										</button>
									</form>

									{#if searchMessage}
										<p class="notice alert">{searchMessage}</p>
									{/if}

									{#if results.length > 0}
										<div class="search-results">
											{#each results as album (album.spotifyAlbumId)}
												<form
													class="search-result"
													method="post"
													action="?/selectAlbum"
													use:enhance
												>
													<input
														type="hidden"
														name="roundId"
														value={data.currentRound.id}
													/>
													<input
														type="hidden"
														name="spotifyAlbumId"
														value={album.spotifyAlbumId}
													/>
													<input
														type="hidden"
														name="albumName"
														value={album.albumName}
													/>
													<input
														type="hidden"
														name="artistName"
														value={album.artistName}
													/>
													<input
														type="hidden"
														name="releaseDate"
														value={album.releaseDate ?? ''}
													/>
													<input
														type="hidden"
														name="imageUrl"
														value={album.imageUrl ?? ''}
													/>
													<input
														type="hidden"
														name="externalUrl"
														value={album.externalUrl ?? ''}
													/>

													<AlbumCard
														album={{
															...album,
															releaseDate:
																album.releaseDate ??
																(data.currentRound.year
																	? String(data.currentRound.year)
																	: null)
														}}
													>
														<div class="album-actions">
															<button class="button small" type="submit">
																<Music2 size={16} />
																<span>Select</span>
															</button>
														</div>
													</AlbumCard>
												</form>
											{/each}
										</div>
									{/if}
								</div>

								<hr class="divider" />

								<form
									class="form-grid"
									method="post"
									action="?/selectAlbum"
									use:enhance
								>
									<input
										type="hidden"
										name="roundId"
										value={data.currentRound.id}
									/>
									<h3>Manual entry</h3>
									<div class="two-col">
										<div class="field">
											<label for="albumName">Album</label>
											<input
												id="albumName"
												name="albumName"
												value={manualDraft?.albumName ?? ''}
												required
											/>
										</div>
										<div class="field">
											<label for="artistName">Artist</label>
											<input
												id="artistName"
												name="artistName"
												value={manualDraft?.artistName ?? ''}
												required
											/>
										</div>
									</div>
									<div class="two-col">
										<div class="field">
											<label for="releaseDate">Release date</label>
											<input
												id="releaseDate"
												value={manualDraft?.releaseDate ?? ''}
												name="releaseDate"
												placeholder={data.currentRound.year
													? String(data.currentRound.year)
													: ''}
											/>
										</div>
										<div class="field">
											<label for="externalUrl">Album link</label>
											<input
												id="externalUrl"
												name="externalUrl"
												type="url"
												value={manualDraft?.externalUrl ?? ''}
											/>
										</div>
									</div>
									<button class="button primary" type="submit">
										<Music2 size={18} />
										<span>Save album</span>
									</button>
								</form>
							{/if}
						{:else if data.currentRound?.status === 'rating'}
							<div class="notice alert">
								{remainingRatings} rating{remainingRatings === 1 ? '' : 's'} left
								before this {roundUnit} wraps.
							</div>

							<div class="album-grid">
								{#each data.selections as selection (selection.id)}
									<AlbumCard
										album={selection}
										pickedBy={{
											name: selection.submittedBy,
											userId: selection.userId
										}}
										score={undefined}
									>
										{#if selection.externalUrl}
											<a
												class="button small align-top"
												href={selection.externalUrl}
												target="_blank"
												rel="external noreferrer"
											>
												<ExternalLink size={15} />
												<span>Open</span>
											</a>
										{/if}
										<div class="album-actions">
											{#if selection.userId === data.session?.user?.id && canDeleteSelection}
												<form
													method="post"
													action="?/deleteSelection"
													use:enhance
												>
													<input
														type="hidden"
														name="roundId"
														value={data.currentRound.id}
													/>
													<button class="button danger small" type="submit">
														<Trash2 size={15} />
														<span>Delete pick</span>
													</button>
												</form>
											{/if}
										</div>

										{#snippet footer()}
											{#if selection.sharesRoundRating}
												<p class="footer-note">
													Shares the rating for this album
												</p>
											{:else if selection.myRating?.isCarriedOver}
												<p class="footer-note">
													Your rating from an earlier round · {selection
														.myRating.displayScore}
												</p>
											{:else}
												{@const savedScore =
													selection.myRating?.displayScore ?? ''}
												<form
													class="rating-form"
													method="post"
													action="?/rateAlbum"
													use:enhance
												>
													<input
														type="hidden"
														name="selectionId"
														value={selection.id}
													/>
													<div class="rating-row">
														<div class="field">
															<label for={`score-${selection.id}`}>Score</label>
															<!-- Preserve the hydrated default so expanding the note keeps the draft score. -->
															<input
																id={`score-${selection.id}`}
																name="score"
																type="number"
																min="0"
																max="5"
																step="0.1"
																defaultValue={savedScore}
																value={savedScore}
																required
															/>
														</div>
														<div class="field">
															<label for={`note-${selection.id}`}>Note</label>
															<textarea
																id={`note-${selection.id}`}
																name="note"
																rows="1"
																class="rating-note"
																class:expanded={expandedNoteSelectionId ===
																	selection.id}
																value={selection.myRating?.note ?? ''}
																onfocus={() =>
																	(expandedNoteSelectionId = selection.id)}
																onblur={(e) => {
																	if (
																		!e.currentTarget.value.trim() &&
																		expandedNoteSelectionId === selection.id
																	) {
																		expandedNoteSelectionId = '';
																	}
																}}></textarea>
														</div>
														<button class="button" type="submit">
															<Star size={16} />
															<span>Rate</span>
														</button>
													</div>
												</form>
											{/if}
										{/snippet}
									</AlbumCard>
								{/each}
							</div>
						{:else if data.trek.status === 'completed'}
							<div class="success alert">
								<span class="align-text-and-icon">
									<CircleCheck size={18} />
									{isCurated
										? 'Everyone has rated every album in the curated list.'
										: isNamed
											? 'All named rounds have been explored.'
											: 'All years in this range have been explored.'}
								</span>
							</div>
						{:else}
							<div class="empty alert">
								This trek is between rounds. {data.trek.roundOrder ===
								'consecutive'
									? 'Start'
									: 'Randomize'} the next {roundUnit} when ready.
							</div>
						{/if}
					</div>
				</section>

				{#if data.selections.length > 0 && data.currentRound?.status === 'selecting'}
					<section class="stack panel">
						<div class="section-header">
							<h2>Selections</h2>
							<span class="badge"
								>{data.progress.selectionCount}/{data.progress
									.participantCount}</span
							>
						</div>
						<div class="album-grid">
							{#each data.selections as selection (selection.id)}
								<AlbumCard
									album={selection}
									pickedBy={{
										name: selection.submittedBy,
										userId: selection.userId
									}}
								/>
							{/each}
						</div>
					</section>
				{/if}

				{#if isCurated}
					<section class="panel">
						<div class="panel-body stack">
							<div class="panel-header">
								<h2>Curated list</h2>
								<span class="badge">{data.curatedAlbums.length} albums</span>
							</div>
							<p class="footer-note">
								{data.trek.secret && !isOwner
									? 'Unrevealed albums remain a surprise until their round begins. '
									: ''}Everyone rates each album. The next album is drawn
								automatically when all open rounds are complete. New
								participants also rate earlier albums.
							</p>
							<div class="album-grid">
								{#each data.curatedAlbums as album (album.id)}
									{@const round = data.rounds.find(
										(round) => round.curatedAlbumId === album.id
									)}
									<AlbumCard
										{album}
										coverFallback={album.isRevealed ? undefined : '?'}
									>
										<div class="album-actions">
											<span
												class="badge"
												class:success={round?.status === 'completed'}
												>{round?.status ?? 'Not drawn'}</span
											>
										</div>
									</AlbumCard>
								{/each}
							</div>
						</div>
					</section>
				{/if}

				{#if data.progress.completedYears > 0}
					{#if isYears}
						<section class="panel">
							<div class="panel-body stack">
								<div class="panel-header">
									<div>
										<h2>Year ranking</h2>
										<p class="footer-note">Concluded years by average score</p>
									</div>
									<span class="badge">{data.rankedYearsCount}</span>
								</div>

								{#if data.rankedYears.length === 0}
									<p class="empty alert">
										No concluded years have been ranked yet.
									</p>
								{:else}
									<div class="ranked-list">
										{#each data.rankedYears as year (year.roundId)}
											<RankedYear
												{year}
												rank={year.rank}
												trekId={data.trek.id}
												albums={year.albums}
											/>
										{/each}
									</div>
								{/if}
							</div>
							{#if data.rankedYearsCount > 5}
								<div class="panel-footer">
									<a
										href={resolve('/treks/[trekId]/year-ranking', {
											trekId: data.trek.id
										})}
										class="goto"
									>
										All year rankings <ChevronsRight />
									</a>
								</div>
							{/if}
						</section>
					{/if}
					<section class="panel">
						<div class="panel-body stack">
							<div class="panel-header">
								<div>
									<h2>Album ranking</h2>
									<p class="footer-note">Across completed rounds</p>
								</div>
								<span class="badge">{data.rankedAlbumsCount}</span>
							</div>

							{#if data.rankedAlbums.length === 0}
								<p class="empty alert">
									No rated albums have been recorded yet.
								</p>
							{:else}
								<div class="ranked-list">
									{#each data.rankedAlbums as album (album.id)}
										<RankedAlbum
											{album}
											trekId={data.trek.id}
											rank={album.rank}
										/>
									{/each}
								</div>
							{/if}
						</div>
						{#if data.rankedAlbumsCount > 10}
							<div class="panel-footer">
								<a
									class="goto"
									href={resolve('/treks/[trekId]/album-ranking', {
										trekId: data.trek.id
									})}>All album rankings <ChevronsRight /></a
								>
							</div>
						{/if}
					</section>
				{/if}
			</div>

			<aside class="stack sidebar">
				{#if isOwner}
					<section class="panel">
						<div
							class="panel-body stack collapsible"
							class:collapsed={manageTrekCollapsed}
						>
							<button
								class="panel-header no-button manage-trek"
								onclick={() => (manageTrekCollapsed = !manageTrekCollapsed)}
							>
								<h2>Manage trek</h2>
								<span class="badge violet">Owner</span>
							</button>

							<div class="panel-content">
								<a
									class="button"
									href={resolve('/treks/[trekId]/edit', {
										trekId: data.trek.id
									})}
								>
									<Pencil size={16} />
									<span>Edit trek</span>
								</a>

								{#if data.progress.participantCount === 1}
									<form method="post" action="?/deleteTrek" use:enhance>
										<button class="button danger" type="submit">
											<Trash2 size={16} />
											<span>Delete trek</span>
										</button>
									</form>
								{:else}
									<p class="footer-note small">
										Treks can only be deleted before another participant joins.
									</p>
								{/if}
							</div>
						</div>
					</section>
				{/if}

				<section class="panel">
					<div class="panel-body stack">
						<div class="panel-header">
							<h2>Participants</h2>
							<span class="badge">{data.participants.length}</span>
						</div>
						<div class="participants">
							{#each data.participants as participant (participant.userId)}
								<div class="participant card">
									{#if participant.image}
										<img class="avatar" src={participant.image} alt="" />
									{:else}
										<div class="avatar"></div>
									{/if}
									<div class="line-height-small">
										<a
											href={resolve('/user/[userId]', {
												userId: participant.userId
											})}
										>
											<strong>{participant.displayName}</strong>
										</a>
										<span class="footer-note small">{participant.role}</span>
									</div>
									{#if isOwner && participant.role !== 'owner'}
										<form
											method="post"
											action="?/removeParticipant"
											use:enhance
										>
											<input
												type="hidden"
												name="participantId"
												value={participant.userId}
											/>
											<button
												class="button danger small icon-only"
												type="submit"
												title="Remove participant"
											>
												<UserMinus size={15} />
											</button>
										</form>
									{/if}
								</div>
							{/each}
						</div>
					</div>
				</section>

				<section class="panel">
					<div class="panel-body stack">
						<div class="panel-header">
							<h2>Timeline</h2>
							<span class="badge">{data.progress.remainingYears} left</span>
						</div>
						{#if data.rounds.length === 0}
							<p class="empty alert">No rounds have been randomized yet.</p>
						{:else}
							<div class="timeline">
								{#each data.rounds as round (round.id)}
									{#if round.status === 'completed'}
										<a
											class="round-chip"
											data-status={round.status}
											href={isCurated || isNamed
												? resolve('/treks/[trekId]/rounds/[roundId]', {
														trekId: data.trek.id,
														roundId: round.id
													})
												: resolve('/treks/[trekId]/years/[year]', {
														trekId: data.trek.id,
														year: String(round.year)
													})}
										>
											<CircleCheck size={15} />
											<span class="text">
												{isCurated
													? data.curatedAlbums.find(
															(album) => album.id === round.curatedAlbumId
														)?.albumName
													: isNamed
														? round.name
														: round.year}
											</span>
										</a>
									{:else}
										<span class="round-chip" data-status={round.status}>
											<Shuffle size={15} />
											<span class="text">
												{isCurated
													? data.curatedAlbums.find(
															(album) => album.id === round.curatedAlbumId
														)?.albumName
													: isNamed
														? round.name
														: round.year}
											</span>
										</span>
									{/if}
								{/each}
							</div>
						{/if}
					</div>
				</section>
			</aside>
		</div>
	</div>
</section>

<style lang="scss">
	.workspace-grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 320px;
		gap: var(--gutter);
		align-items: start;

		@container app (width < 834px) {
			grid-template-columns: 1fr;
		}

		.panel-header {
			margin-block-end: var(--gutter);
		}

		aside {
			.panel-header {
				margin-block-end: 0;
			}
		}
	}

	.trek-hero {
		align-items: flex-end;
		grid-template-columns: 1fr auto;

		@container app (width < 600px) {
			grid-template-columns: 1fr;
		}
	}

	.form-grid.search {
		grid-template-columns: 1fr auto;
		align-items: last baseline;

		+ p {
			margin-block-start: var(--gutter);
		}
	}

	.search-results {
		margin-block-start: var(--gutter);
	}

	.album-actions {
		display: flex;
		flex-wrap: wrap;
		gap: calc(var(--gap) / 1.5);
		margin-block-start: var(--gap);
	}

	.invite-box {
		width: 100%;
		appearance: none;
		color: inherit;
		font: inherit;
		text-align: start;
		cursor: pointer;
		display: grid;
		gap: var(--gap);
		padding: var(--gutter);
		border: 1px solid var(--line);
		border-radius: var(--border-radius);
		background: var(--surface);

		&:hover {
			border-color: var(--line-strong);
		}

		&:focus-visible {
			outline: 2px solid var(--brand);
			outline-offset: 2px;
		}
	}

	:global(.copy-icon) {
		margin-inline-start: auto;
	}

	.invite-box code {
		display: block;
		overflow: hidden;
		padding: var(--gap);
		border-radius: calc(var(--border-radius) * 0.75);
		background: var(--surface-soft);
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.manage-trek {
		margin-block-end: 0;
	}

	.rating-row {
		display: grid;
		grid-template-columns: 4rem minmax(0, 1fr) auto;
		gap: var(--gutter);
		align-items: start;

		.button {
			align-self: flex-end;
		}

		@container app (width < 600px) {
			grid-template-columns: 1fr;
		}
	}

	.rating-note:not(.expanded) {
		min-height: 2.75rem;
		resize: none;
	}
</style>
