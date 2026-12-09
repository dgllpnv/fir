import type { TarefaNaLista } from '@fir/contracts'
import { describe, expect, it } from 'vitest'
import { dataDoCartao } from './cartao-de-sessao'

/**
 * A data do cartão de sessão (pedido da diretoria, vídeo de 08/12): a sessão
 * realizada mostra o dia em que FOI FEITA, e não o prazo. Sem isso a equipe
 * anotava "Realizada 01/12" na observação.
 */
const sessao: TarefaNaLista = {
  id: '22222222-2222-4222-8222-222222222222',
  solicitanteId: 'p9',
  solicitanteNome: 'Helena',
  responsavelId: 'p1',
  responsavelNome: 'Juliana',
  grupoId: null,
  grupoNome: null,
  destino: { tipo: 'pessoa', id: 'p1', nome: 'Juliana' },
  tarefaOrigemId: null,
  fluxo: [],
  contatoId: null,
  contatoNome: null,
  descricao: 'Aplicação 3/12 · Tirzepatida',
  prazo: '2026-12-08',
  hora: '17:00',
  prioridade: 'normal',
  status: 'aberta',
  concluidaEm: null,
  realizadaEm: null,
  criadaEm: '2026-11-10T12:00:00.000Z',
  pacienteId: null,
  pacienteNome: null,
  pacienteTelefone: null,
  pacienteConferirCadastro: false,
  tipo: 'Sessão de programa',
  etapa: null,
  historico: [],
  valorOrcamento: null,
  valorFechado: null,
  valorDeReferencia: null,
  orcamentoParcial: false,
  programaOrcado: null,
  itensOrcamento: null,
  motivoPerdaId: null,
  proximoPassoEm: null,
  confirmacaoEnviadaEm: null,
  resultado: '',
  obs: '',
  serieId: null,
  recorrencia: '',
  unidadeId: null,
  campanhaId: null,
  kpi: null,
  lancamentoDeKpi: null,
  atrasada: false,
  sessao: null,
  pagamento: null,
}

describe('dataDoCartao', () => {
  it('sessão aberta: o prazo e a hora marcada', () => {
    expect(dataDoCartao(sessao)).toEqual({ texto: '08/12/2026 · 17:00', prazoOriginal: null })
  })

  it('realizada noutro dia: o dia em que foi feita, e o prazo original ao lado', () => {
    const feita = { ...sessao, status: 'concluida' as const, concluidaEm: '2026-12-07T15:00:00.000Z', realizadaEm: '2026-12-07' }
    expect(dataDoCartao(feita)).toEqual({ texto: '07/12/2026', prazoOriginal: '08/12' })
  })

  it('realizada no próprio prazo: só a data, sem repetir o prazo', () => {
    const feita = { ...sessao, status: 'concluida' as const, concluidaEm: '2026-12-08T15:00:00.000Z', realizadaEm: '2026-12-08' }
    expect(dataDoCartao(feita)).toEqual({ texto: '08/12/2026', prazoOriginal: null })
  })
})
