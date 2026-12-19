<script lang="ts">
	import { enhance } from '$lib/form-enhance';
	import { RatingScale } from '$lib/rating';
	import { Star } from '@lucide/svelte';

	/** Rating fields and submission controls shared by active and previously rated album picks. */
	let {
		action,
		selectionId,
		score = null,
		note = null,
		submitLabel = 'Rate',
		expandedNoteSelectionId = $bindable<string | undefined>()
	}: {
		action: string;
		selectionId: string;
		score?: string | null;
		note?: string | null;
		submitLabel?: string;
		expandedNoteSelectionId?: string;
	} = $props();
</script>

<form class="rating-form" method="post" {action} use:enhance>
	<input type="hidden" name="selectionId" value={selectionId} />
	<div class="rating-row">
		<div class="field">
			<label for="score-{selectionId}">Score</label>
			<!-- Preserve the hydrated default so expanding the note keeps the draft score. -->
			<input
				id="score-{selectionId}"
				name="score"
				type="number"
				min={RatingScale.minimum}
				max={RatingScale.maximum}
				step={1 / RatingScale.tenthsPerPoint}
				defaultValue={score ?? ''}
				value={score ?? ''}
				required
			/>
		</div>
		<div class="field">
			<label for="note-{selectionId}">Note</label>
			<textarea
				id="note-{selectionId}"
				name="note"
				rows="1"
				class="rating-note"
				class:expanded={expandedNoteSelectionId === selectionId}
				value={note ?? ''}
				onfocus={() => (expandedNoteSelectionId = selectionId)}
				onblur={(event) => {
					if (
						!event.currentTarget.value.trim() &&
						expandedNoteSelectionId === selectionId
					) {
						expandedNoteSelectionId = undefined;
					}
				}}></textarea>
		</div>
		<button class="button" type="submit">
			<Star size={16} aria-hidden="true" />
			<span>{submitLabel}</span>
		</button>
	</div>
</form>

<style lang="scss">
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
