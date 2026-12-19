<script lang="ts">
	import { resolve } from '$app/paths';
	import TrekForm from '$lib/components/TrekForm.svelte';
	import { ArrowLeft } from '@lucide/svelte';
	import type { ActionData, PageData } from './$types';
	import { AppName } from '$lib/trek-types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
</script>

<svelte:head><title>Edit {data.trek.name} · {AppName}</title></svelte:head>

<section class="page stack">
	<div class="content-frame narrow stack">
		<a
			class="button ghost back-link"
			href={resolve(
				data.trek.type === 'public'
					? '/public-treks/[trekId]'
					: '/treks/[trekId]',
				{ trekId: data.trek.id }
			)}
		>
			<ArrowLeft size={16} />
			{data.trek.name}
		</a>
		<div class="section-header main-header">
			<div>
				<p class="eyebrow">Trek settings</p>
				<h1>Edit trek</h1>
			</div>
		</div>
		<section class="panel">
			<div class="panel-body stack">
				{#if form?.updateError}
					<p class="form-error alert">{form.updateError}</p>
				{/if}
				{#if data.trek.type === 'public'}
					<p class="footer-note notice alert">
						The published album lineup is fixed. You can edit the name and
						description.
					</p>
				{:else if data.canEditStructure}
					<p class="notice alert">
						Changing the Trek structure resets its rounds, selections, and
						ratings. Changes to the name and description preserve progress.
					</p>
				{:else}
					<p class="footer-note notice alert">
						You can still change the name and description after another
						participant joins.
					</p>
				{/if}
				<TrekForm
					action="?/updateTrek"
					mode="edit"
					initialType={data.trek.type}
					initialName={data.trek.name}
					initialDescription={data.trek.description}
					initialRoundOrder={data.trek.roundOrder}
					initialSecret={data.trek.secret}
					initialAlbums={data.albums}
					initialRounds={data.rounds}
					initialStartYear={data.trek.startYear}
					initialEndYear={data.trek.endYear}
					lastConcludedYear={data.lastConcludedYear}
					spotifySearchConfigured={data.spotifySearchConfigured}
					structureEditable={data.canEditStructure}
					values={form?.values}
				/>
			</div>
		</section>
	</div>
</section>
