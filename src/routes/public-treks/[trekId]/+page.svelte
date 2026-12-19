<script lang="ts">
	import { resolve } from '$app/paths';
	import AlbumCard from '$lib/components/AlbumCard.svelte';
	import AlbumRatingForm from '$lib/components/AlbumRatingForm.svelte';
	import AuthButtons from '$lib/components/AuthButtons.svelte';
	import { Button } from '$lib/components/ui/button';
	import { enhance } from '$lib/form-enhance';
	import { AppName } from '$lib/trek-types';
	import { ArrowLeft } from '@lucide/svelte';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	let expandedNoteSelectionId = $state<string>();
	const current = $derived(
		data.albums.find((album) => album.id === data.progress?.currentPickId)
	);
</script>

<svelte:head><title>{data.trek.name} · {AppName}</title></svelte:head>

<section class="page stack">
	<div class="content-frame stack">
		<a class="button ghost back-link" href={resolve('/')}
			><ArrowLeft size={16} /> Dashboard</a
		>
		<div class="section-header main-header">
			<div>
				<p class="eyebrow">Public Trek</p>
				<h1>{data.trek.name}</h1>
				{#if data.trek.description}<p>{data.trek.description}</p>{/if}
			</div>
			{#if data.isCurator}
				<Button
					href={resolve('/treks/[trekId]/edit', { trekId: data.trek.id })}
					variant="outline">Edit Trek</Button
				>
			{/if}
		</div>
		{#if form?.actionError}
			<p class="form-error alert" role="alert">{form.actionError}</p>
		{/if}
		<section class="panel">
			<div class="panel-body stack">
				{#if data.progress}
					<div class="panel-header">
						<div>
							<h2>{current?.albumName ?? 'Trek completed'}</h2>
							{#if current}<p class="footer-note">
									Round {current.position} · rating
								</p>{/if}
						</div>
					</div>
					<p class="muted">
						{data.progress.ratedCount} of {data.albums.length} albums rated
					</p>
					{#if current}
						<div class="album-grid">
							{#key current.id}
								<AlbumCard album={current} openUrl={current.externalUrl}>
									{#snippet footer()}
										<AlbumRatingForm
											action="?/rate"
											selectionId={current.id}
											bind:expandedNoteSelectionId
										/>
									{/snippet}
								</AlbumCard>
							{/key}
						</div>
					{/if}
				{:else if data.isSignedIn}
					<form method="post" action="?/join" use:enhance>
						<Button type="submit">Join Public Trek</Button>
					</form>
				{:else}
					<h2>Sign in to join</h2>
					<AuthButtons
						providers={data.authProviders}
						redirectTo={resolve('/public-treks/[trekId]', {
							trekId: data.trek.id
						})}
					/>
				{/if}
			</div>
		</section>
		{#if data.canDelete}
			<details class="panel panel-body">
				<summary>Delete Public Trek</summary>
				<form method="post" action="?/deleteTrek" class="stack" use:enhance>
					<p>This will permanently delete the published lineup.</p>
					<Button type="submit" variant="destructive">Delete Public Trek</Button
					>
				</form>
			</details>
		{/if}
		<section class="panel">
			<div class="panel-body stack">
				<h2>Album lineup</h2>
				<div class="album-grid">
					{#each data.albums as album (album.id)}
						<AlbumCard {album} rank={album.position}>
							{#snippet footer()}
								{#if album.rating}
									<details>
										<summary>Edit your Rating ({album.displayScore})</summary>
										<AlbumRatingForm
											action="?/rate"
											selectionId={album.id}
											score={album.displayScore}
											note={album.rating.note}
											submitLabel="Update Rating"
											bind:expandedNoteSelectionId
										/>
									</details>
								{/if}
							{/snippet}
						</AlbumCard>
					{/each}
				</div>
			</div>
		</section>
		<section class="panel">
			<div class="panel-body stack">
				<h2>Album rankings</h2>
				{#if data.rankings.length}
					<div class="album-grid">
						{#each data.rankings as album (album.id)}
							<AlbumCard
								{album}
								rank={album.rank}
								score={{
									value: album.averageScore,
									label: `${album.ratingCount} ${album.ratingCount === 1 ? 'rating' : 'ratings'}`
								}}
							/>
						{/each}
					</div>
				{:else}
					<p class="muted">The rankings will appear after the first Rating.</p>
				{/if}
			</div>
		</section>
	</div>
</section>
