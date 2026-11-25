import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * **O MEDX POR GRUPO NÃO CRUZA CLÍNICA PELO CÓDIGO — arquitetura** (spec
 * `medx-o-que-e-desta-clinica` R3; ADR 2026-11-24-medx-por-grupo, item 8).
 *
 * A conta do MedX é entre clínicas, e por isso a regra mora inteira no banco,
 * nas funções SECURITY DEFINER da 0116. Do lado do código:
 *
 *  1. Nada em `apps/api/src/integracoes/` usa `semIsolamentoDeClinica`: o
 *     que é de outra clínica chega só pelo que as funções devolvem.
 *  2. Nenhum código de produção escreve o nome das duas tabelas da conta
 *     (nenhum papel tem GRANT nelas; isto barra a tentativa antes do deploy).
 */
const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = join(RAIZ, 'apps/api/src')

function fontes(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) return n === 'node_modules' || n === '__tests__' ? [] : fontes(p)
    return /\.ts$/.test(n) && !/\.test\.ts$/.test(n) ? [p] : []
  })
}
const rel = (p: string) => relative(RAIZ, p).split(sep).join('/')
const semComentarios = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const todos = fontes(SRC).map((p) => ({ p: rel(p), s: semComentarios(readFileSync(p, 'utf8')) }))

describe('o MedX por grupo — arquitetura', () => {
  it('a varredura enxerga o código da integração', () => {
    expect(todos.some((f) => f.p === 'apps/api/src/integracoes/medx/faturamento-do-medx.ts')).toBe(true)
  })

  it('a integração nunca usa semIsolamentoDeClinica', () => {
    const achados = todos.filter((f) => f.p.startsWith('apps/api/src/integracoes/') && /semIsolamentoDeClinica/.test(f.s))
    expect(achados.map((f) => f.p)).toEqual([])
  })

  it('nenhum código de produção nomeia as tabelas da conta do MedX', () => {
    const achados = todos.filter((f) => /\b(contas_do_medx|impressoes_da_conta_do_medx)\b/.test(f.s))
    expect(achados.map((f) => f.p)).toEqual([])
  })
})
