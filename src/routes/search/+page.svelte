<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import AlbumCard from '$lib/components/AlbumCard.svelte';
	import PageNav from '$lib/components/PageNav.svelte';
	import { AppName } from '$lib/trek-types';
	import { Search } from '@lucide/svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head>
	<title>Search albums · {AppName}</title>
</svelte:head>

<section class="page stack">
	<div class="content-frame stack">
		<h1>Search albums</h1>

		<form class="panel" method="GET" action={resolve('/search')} role="search">
			<div class="panel-body search-fields">
				<div class="field">
					<label for="album-query">Artist or album</label>
					{#key page.url.search}
						<input type="search" id="album-query" name="q" value={data.query} />
					{/key}
				</div>
				<div class="field">
					<label for="trek-filter">Trek</label>
					<select
						id="trek-filter"
						name="trekId"
						value={data.trekId ?? ''}
						onchange={(event) => event.currentTarget.form?.requestSubmit()}
					>
						<option value="">All Treks</option>
						{#if data.trekId && !data.treks.some((trek) => trek.id === data.trekId)}
							<option value={data.trekId}>Unavailable Trek</option>
						{/if}
						{#each data.treks as trek (trek.id)}
							<option value={trek.id}>{trek.name}</option>
						{/each}
					</select>
				</div>
				<div class="field">
					<label for="listener-filter">Added by</label>
					<select
						id="listener-filter"
						name="addedBy"
						value={data.addedById ?? ''}
						onchange={(event) => event.currentTarget.form?.requestSubmit()}
					>
						<option value="">All listeners</option>
						{#if data.addedById && !data.listeners.some((listener) => listener.id === data.addedById)}
							<option value={data.addedById}>Unavailable listener</option>
						{/if}
						{#each data.listeners as listener (listener.id)}
							<option value={listener.id}>{listener.name}</option>
						{/each}
					</select>
				</div>
				<button class="button primary" type="submit">
					<Search class="size-4" aria-hidden="true" />
					Search
				</button>
			</div>
		</form>

		{#if !data.hasCriteria}
			<p class="muted">Enter an artist or album name, or choose a filter.</p>
		{:else if data.total === 0}
			<p class="empty alert">No albums match your search.</p>
		{:else}
			<p class="muted">{data.total} {data.total === 1 ? 'album' : 'albums'}</p>
			<div class="album-grid">
				{#each data.albums as album (album.id)}
					{@const roundLabel =
						album.roundYear ??
						album.roundName ??
						`Round ${album.roundPosition}`}
					{@const href =
						album.trekType === 'public'
							? resolve('/public-treks/[trekId]', { trekId: album.trekId })
							: album.roundStatus === 'completed'
								? album.roundYear === null
									? resolve('/treks/[trekId]/rounds/[roundId]', {
											trekId: album.trekId,
											roundId: album.roundId
										})
									: resolve('/treks/[trekId]/years/[year]', {
											trekId: album.trekId,
											year: String(album.roundYear)
										})
								: resolve('/treks/[trekId]', { trekId: album.trekId })}
					<AlbumCard {album}>
						{#snippet footer()}
							<a class="muted underline" {href}
								>{album.trekName} · {roundLabel}</a
							>
						{/snippet}
					</AlbumCard>
				{/each}
			</div>
			{#if data.navigation && data.navigation.items.length > 1}
				<PageNav
					nav={data.navigation}
					path="/search"
					pathArgs={undefined}
					query={{
						q: data.query || undefined,
						trekId: data.trekId,
						addedBy: data.addedById
					}}
				/>
			{/if}
		{/if}
	</div>
</section>

<style>
	.panel {
		background-color: oklch(from var(--surface) l c h / 0.4);
	}

	.search-fields {
		display: grid;
		grid-template-columns: minmax(0, 2fr) repeat(2, minmax(0, 1fr)) auto;
		align-items: end;
		gap: var(--gap);
	}

	@media (max-width: 52rem) {
		.search-fields {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}

	@media (max-width: 36rem) {
		.search-fields {
			grid-template-columns: minmax(0, 1fr);
		}
	}
</style>
