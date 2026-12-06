import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { diaPedido, tituloDaLista } from './tela-recebimentos'

/**
 * **O DIA DA LISTA DE RECEBIMENTOS** (pedido da cliente, 2026-12-06).
 *
 * A cliente só via os recebimentos de hoje e abria o Relatório 8 para ver os
 * de ontem. O que se segura aqui: o título diz de que dia é a lista, o seletor
 * nunca vai depois de `hoje` (que vem do servidor), e os rótulos acessíveis
 * existem. Sem Testing Library nesta árvore: o resto é a varredura da fonte.
 */
const HOJE = '2026-12-06'

describe('tituloDaLista', () => {
  it('hoje é "Recebimentos de hoje"', () => {
    expect(tituloDaLista(HOJE, HOJE)).toBe('Recebimentos de hoje')
  })
  it('outro dia do mesmo ano sai em dd/mm', () => {
    expect(tituloDaLista('2026-12-05', HOJE)).toBe('Recebimentos de 05/12')
  })
  it('dia de outro ano leva o ano', () => {
    expect(tituloDaLista('2025-12-31', '2026-01-01')).toBe('Recebimentos de 31/12/2025')
  })
})

describe('diaPedido', () => {
  it('aceita um dia passado', () => {
    expect(diaPedido('2026-11-30', HOJE, HOJE)).toBe('2026-11-30')
  })
  it('nunca passa de hoje', () => {
    expect(diaPedido('2026-12-07', '2026-12-05', HOJE)).toBe(HOJE)
  })
  it('campo apagado ou incompleto mantém o dia atual', () => {
    expect(diaPedido('', '2026-12-05', HOJE)).toBe('2026-12-05')
    expect(diaPedido('2026-1', '2026-12-05', HOJE)).toBe('2026-12-05')
  })
})

describe('a fonte da tela', () => {
  const fonte = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'tela-recebimentos.tsx'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')

  it('o seletor tem os rótulos acessíveis e o teto em hoje', () => {
    expect(fonte).toContain('aria-label="Dia dos recebimentos"')
    expect(fonte).toContain('aria-label="Dia anterior"')
    expect(fonte).toContain('aria-label="Próximo dia"')
    expect(fonte).toMatch(/disabled=\{diaVisto >= hoje\}/)
  })

  it('a lista pede o dia escolhido, e o navegador não decide que dia é hoje', () => {
    expect(fonte).toContain('consultaEmTexto({ dia: diaVisto })')
    expect(fonte).not.toMatch(/new Date\(\)/)
  })

  it('nenhum total por forma de pagamento na lista (regra 6)', () => {
    expect(fonte).not.toMatch(/Total recebido/)
  })
})
