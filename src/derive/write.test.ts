import { assertEquals } from 'jsr:@std/assert'
import postgres from 'postgres'
import { config } from '../config.js'
import { DERIVE_VERSION, type DerivedTitle } from './index.js'
import { writeTitles } from './write.js'

/**
 * Slugs moving between titles, against the real unique index — the failure is
 * a Postgres constraint, so a mock would prove nothing. Ids sit far outside
 * IGDB's range so a dump load can never collide with them.
 */

const sql = postgres(config.DATABASE_URL, { max: 1, onnotice: () => {} })

const A = 999_320_001
const B = 999_320_002
const ids = [A, B]

function title(id: number, slug: string): DerivedTitle {
	return {
		id,
		slug,
		name: slug,
		displayName: slug,
		summary: null,
		summaryDisplay: null,
		gameType: 0,
		firstReleaseDate: null,
		releaseYear: null,
		coverImageId: null,
		platforms: [],
		genres: [],
		developers: [],
		publishers: [],
		editions: [],
		expansionsNormalized: [],
		extraCoverImageIds: [],
		similar: [],
		websites: [],
		externalGames: [],
		popularity: 0,
		status: 'live',
		sourceHash: `test-${id}-${slug}`,
		deriveVersion: DERIVE_VERSION,
		members: [],
		terms: [],
	}
}

async function slugs(): Promise<Record<number, string>> {
	const rows = await sql<Array<{ id: string; slug: string }>>`
		select id, slug from titles where id = any(${ids})
	`
	return Object.fromEntries(rows.map((r) => [Number(r.id), r.slug]))
}

async function cleanup() {
	await sql`delete from titles where id = any(${ids})`
}

Deno.test({
	name: 'writeTitles survives IGDB moving slugs between titles',
	sanitizeResources: false,
	sanitizeOps: false,
	async fn(t) {
		await cleanup()
		try {
			await writeTitles([title(A, 'test-slug-purgatory'), title(B, 'test-slug-naraku')])

			await t.step('two titles swapping slugs in one write', async () => {
				await writeTitles([title(A, 'test-slug-naraku'), title(B, 'test-slug-purgatory')])
				assertEquals(await slugs(), { [A]: 'test-slug-naraku', [B]: 'test-slug-purgatory' })
			})

			await t.step('a slug claimed from a title not in the write', async () => {
				await writeTitles([title(B, 'test-slug-naraku')])
				assertEquals(await slugs(), {
					[A]: `test-slug-naraku~${A}`,
					[B]: 'test-slug-naraku',
				})
			})

			await t.step('the parked title takes its new slug on its own derive', async () => {
				await writeTitles([title(A, 'test-slug-purgatory-naraku')])
				assertEquals(await slugs(), {
					[A]: 'test-slug-purgatory-naraku',
					[B]: 'test-slug-naraku',
				})
			})
		} finally {
			await cleanup()
			await sql.end()
		}
	},
})
