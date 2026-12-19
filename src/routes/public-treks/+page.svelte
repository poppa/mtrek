<script lang="ts">
	import { resolve } from '$app/paths';
	import { AppName } from '$lib/trek-types';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Search } from '@lucide/svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head><title>Public Treks · {AppName}</title></svelte:head>

<section class="page stack">
	<div class="content-frame narrow stack">
		<h1>Public Treks</h1>
		<form
			method="get"
			action={resolve('/public-treks')}
			class="panel panel-body stack"
			role="search"
		>
			<div class="row form-row">
				<div class="field">
					<label for="public-trek-search">Trek title</label>
					<Input
						id="public-trek-search"
						type="search"
						name="q"
						value={data.query}
					/>
				</div>
				<div class="local-button">
					<Button type="submit"><Search aria-hidden="true" /> Search</Button>
				</div>
			</div>
		</form>
		{#if data.treks.length}
			{#each data.treks as trek (trek.id)}
				<article class="panel panel-body stack">
					<h2>
						<a href={resolve('/public-treks/[trekId]', { trekId: trek.id })}
							>{trek.name}</a
						>
					</h2>
					{#if trek.description}<p class="muted">{trek.description}</p>{/if}
				</article>
			{/each}
		{:else}
			<p class="empty alert">
				{data.query
					? 'No Public Treks match your search.'
					: 'No Public Treks have been published yet.'}
			</p>
		{/if}
	</div>
</section>

<style>
	.form-row {
		display: grid;
		grid-template-columns: 1fr auto;
	}

	.local-button {
		align-self: end;
	}
</style>
