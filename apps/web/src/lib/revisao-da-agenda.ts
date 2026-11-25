import type { CartoesEmRevisaoDaAgenda, DecidirForaDoFiltro, ForaDoFiltroDaAgenda } from '@fir/contracts'
import { diaEmTexto } from './formato'

/**
 * As decisões de tela das duas listas da agenda do MedX no balcão (spec
 * `medx-o-que-e-desta-clinica` R5, LG-7 e NG-7 b; ticket T6d), separadas do
 * JSX para serem testadas sem Testing Library.
 *
 * Nada aqui decide o que entra nas listas: as duas chegam prontas de
 * `/v1/agenda-externa/cartoes-em-revisao` e `/fora-do-filtro`. A tela só
 * evita mostrar o MESMO cartão duas vezes — o servidor grava uma decisão por
 * cartão, nas duas listas (T6a), então um segundo botão para ele só confundiria.
 */

export type CartaoEmRevisao = CartoesEmRevisaoDaAgenda['cartoes'][number]
export type ConsultaForaDoFiltro = ForaDoFiltroDaAgenda['consultas'][number]
export type QualLista = 'revisao' | 'fora-do-filtro'
export type Decisao = DecidirForaDoFiltro['decisao']

/**
 * A consulta que também está em revisão aparece só na revisão: ela é a mais
 * específica ("veio de uma configuração errada"), e decidir lá resolve as duas.
 */
export function foraDoFiltroSemRepetir(
  revisao: readonly CartaoEmRevisao[],
  fora: readonly ConsultaForaDoFiltro[],
): ConsultaForaDoFiltro[] {
  const naRevisao = new Set(revisao.map((c) => c.tarefaId))
  return fora.filter((c) => !naRevisao.has(c.tarefaId))
}

/** Quem o cartão é: a paciente, ou a descrição quando não há paciente ("Conferir esta consulta"). */
export function quemDoCartao(c: { pacienteNome: string | null; descricao: string }): string {
  return c.pacienteNome ?? c.descricao
}

/** "dd/mm/aaaa às 14:30", no fuso da clínica (o servidor já mandou o dia e a hora dela). */
export function quandoDoCartao(c: { dia: string; hora: string | null }): string {
  return c.hora === null ? diaEmTexto(c.dia) : `${diaEmTexto(c.dia)} às ${c.hora}`
}

/** O caminho do `PUT` de cada lista. */
export function caminhoDaDecisao(lista: QualLista, tarefaId: string): string {
  const base = lista === 'revisao' ? 'v1/agenda-externa/cartoes-em-revisao' : 'v1/agenda-externa/fora-do-filtro'
  return `${base}/${encodeURIComponent(tarefaId)}`
}

/** O corpo do `PUT`: o motivo só vai quando há um (sessão do Suporte Firmare). */
export function corpoDaDecisao(decisao: Decisao, motivo?: string): { decisao: Decisao; motivo?: string } {
  return motivo === undefined || motivo === '' ? { decisao } : { decisao, motivo }
}

/** O toast que confirma o que aconteceu (`docs/design.md` §4: toda ação confirma). */
export function recadoDaDecisao(lista: QualLista, decisao: Decisao, quem: string): string {
  if (decisao === 'excluir') return `Cartão de ${quem} excluído. O histórico fica guardado.`
  return lista === 'fora-do-filtro'
    ? `Cartão de ${quem} mantido sem agenda: ele fica e deixa de seguir o MedX.`
    : `Cartão de ${quem} mantido.`
}
