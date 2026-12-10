import { inArray, sql as drizzleSql } from 'drizzle-orm'
import { db } from '../db/client.js'
import { titleMembers, titles, titleTerms } from '../db/schema.derived.js'
import { logger } from '../logger.js'
import type { DerivedTitle } from './index.js'

/**
 * Writing derived titles.
 *
 * Through Drizzle rather than raw SQL, because `titles` mixes jsonb, text[] and
 * timestamptz columns and Drizzle already knows how to bind each one. The
 * batching exists for one reason: Postgres caps a statement at 65,535 bound
 * parameters, and `titles` has 25 columns.
 */

const TITLE_CHUNK = 400
const ROW_CHUNK = 2000

export async function writeTitles(derived: DerivedTitle[]): Promise<void> {
	if (derived.length === 0) return

	const titleIds = derived.map((d) => d.id)

	await db.transaction(async (tx) => {
		for (const chunk of chunks(derived, TITLE_CHUNK)) {
			await releaseClaimedSlugs(tx, chunk)
			await tx
				.insert(titles)
				.values(
					chunk.map((d) => ({
						id: d.id,
						slug: d.slug,
						name: d.name,
						displayName: d.displayName,
						summary: d.summary,
						summaryDisplay: d.summaryDisplay,
						gameType: d.gameType,
						firstReleaseDate: d.firstReleaseDate,
						releaseYear: d.releaseYear,
						coverImageId: d.coverImageId,
						platforms: d.platforms,
						genres: d.genres,
						developers: d.developers,
						publishers: d.publishers,
						editions: d.editions,
						expansionsNormalized: d.expansionsNormalized,
						extraCoverImageIds: d.extraCoverImageIds,
						similar: d.similar,
						websites: d.websites,
						externalGames: d.externalGames,
						popularity: d.popularity,
						status: d.status,
						sourceHash: d.sourceHash,
						deriveVersion: d.deriveVersion,
						derivedAt: new Date(),
					})),
				)
				.onConflictDoUpdate({
					target: titles.id,
					set: updateAllFrom(
						'slug',
						'name',
						'display_name',
						'summary',
						'summary_display',
						'game_type',
						'first_release_date',
						'release_year',
						'cover_image_id',
						'platforms',
						'genres',
						'developers',
						'publishers',
						'editions',
						'expansions_normalized',
						'extra_cover_image_ids',
						'similar',
						'websites',
						'external_games',
						'popularity',
						'status',
						'source_hash',
						'derive_version',
						'derived_at',
					),
				})
		}

		// Members and terms are rewritten wholesale per title. Deleting by
		// title_id (not by game_id) is what lets a game move between titles: the
		// old title drops it, the new one claims it via the conflict update.
		await tx.delete(titleTerms).where(inArray(titleTerms.titleId, titleIds))
		await tx.delete(titleMembers).where(inArray(titleMembers.titleId, titleIds))

		const memberRows = derived.flatMap((d) =>
			d.members.map((m) => ({ gameId: m.gameId, titleId: d.id, foldType: m.foldType })),
		)
		for (const chunk of chunks(memberRows, ROW_CHUNK)) {
			await tx
				.insert(titleMembers)
				.values(chunk)
				.onConflictDoUpdate({
					target: titleMembers.gameId,
					set: updateAllFrom('title_id', 'fold_type'),
				})
		}

		const termRows = derived.flatMap((d) =>
			d.terms.map((t) => ({
				titleId: d.id,
				term: t.term,
				termNorm: t.termNorm,
				kind: t.kind,
				weight: t.weight,
			})),
		)
		for (const chunk of chunks(termRows, ROW_CHUNK)) {
			await tx.insert(titleTerms).values(chunk).onConflictDoNothing()
		}
	})
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * Move aside any live title still holding a slug that another title is about
 * to claim.
 *
 * IGDB moves slugs between games. On 2026-12-05 it renamed 145183 from
 * "Purgatory" to "Naraku" and 291847 from "Naraku" to "Purgatory: Naraku",
 * handing `naraku` from one to the other. Slugs are unique across live titles,
 * so writing 145183 with `naraku` fails while 291847's row still has it — and
 * the index is partial, so it cannot be made deferrable.
 *
 * The holder gets `<slug>~<id>`, which no IGDB slug can equal. If it is being
 * derived in this same write, its own upsert gives it its new slug moments
 * later; if not, its game's slug changed in the mirror too, so it is already
 * queued for derive and the placeholder lasts only until then.
 */
async function releaseClaimedSlugs(tx: Tx, chunk: DerivedTitle[]): Promise<void> {
	const claims = chunk.filter((d) => d.status === 'live').map((d) => ({ id: d.id, slug: d.slug }))
	if (claims.length === 0) return

	const released = await tx.execute<{ id: number; slug: string }>(drizzleSql`
		update titles t
		set slug = t.slug || '~' || t.id
		from jsonb_to_recordset(${JSON.stringify(claims)}::jsonb) as claim(id bigint, slug text)
		where t.status = 'live' and t.slug = claim.slug and t.id <> claim.id
		returning t.id, claim.slug
	`)
	if (released.length > 0) {
		logger.warn({ released: [...released] }, 'Released slugs claimed by another title')
	}
}

/** `col = excluded.col` for each column, which is all every upsert here wants. */
function updateAllFrom(...columns: string[]): Record<string, ReturnType<typeof drizzleSql>> {
	return Object.fromEntries(columns.map((c) => [toCamel(c), drizzleSql.raw(`excluded."${c}"`)]))
}

function toCamel(s: string): string {
	return s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())
}

function* chunks<T>(items: T[], size: number): Generator<T[]> {
	for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size)
}

/** Remove titles that no longer exist — a root that folded into another title. */
export async function deleteTitles(titleIds: number[]): Promise<void> {
	if (titleIds.length === 0) return
	await db.transaction(async (tx) => {
		await tx.delete(titleTerms).where(inArray(titleTerms.titleId, titleIds))
		await tx.delete(titleMembers).where(inArray(titleMembers.titleId, titleIds))
		await tx.delete(titles).where(inArray(titles.id, titleIds))
	})
}
