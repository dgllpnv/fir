import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Faixa } from './tela-programas'

/**
 * A setinha das SESSÕES ATRASADAS (pedido da diretoria, 08/12): com 27
 * atrasadas, o resto da agenda ficava lá embaixo. A faixa abre como sempre,
 * e o título recolhe — o número continua visível.
 */
const base = {
  titulo: 'Sessões atrasadas',
  itens: [],
  vazio: 'Nenhuma.',
  atencao: true,
  podeReceber: false,
  concluir: async () => {},
  reabrir: async () => {},
  hojeDoServidor: '2026-12-08',
}

describe('a faixa da agenda de sessões', () => {
  it('recolhível: <details> aberto, com o título e o número no summary', () => {
    const h = renderToStaticMarkup(createElement(Faixa, { ...base, recolhivel: true }))
    // A mesma seta de Contas: logo depois do número, colada no título (CSS).
    expect(h).toMatch(/^<details class="grupo atencao grupo-recolhido" open="">/)
    expect(h).toMatch(/<summary><h3>Sessões atrasadas <span class="contador atraso num">0<\/span><\/h3><\/summary>/)
  })

  it('as outras faixas continuam fixas', () => {
    const h = renderToStaticMarkup(createElement(Faixa, { ...base, titulo: 'Hoje', atencao: false }))
    expect(h).toMatch(/^<div class="grupo">/)
    expect(h).not.toContain('<details')
  })
})
