import type { UnidadeDoMedxNoSelo } from '@fir/contracts'
import { diaCivil } from '@fir/domain'
import { diaEmTexto } from './formato'

/**
 * O complemento do selo "lido do MedX": qual clínica do MedX é lida, e desde
 * quando ela vale (spec `medx-o-que-e-desta-clinica` R6, NG-4). Trocar a
 * clínica do MedX recalcula todos os meses, inclusive os fechados — e é esta
 * linha que explica por que um número antigo mudou.
 *
 * O dia sai no fuso da CLÍNICA (regra 22), nunca no do aparelho.
 */
export function unidadeDoMedxEmTexto(u: UnidadeDoMedxNoSelo, fuso: string): string {
  const quando = new Date(u.desde)
  const desde = Number.isNaN(quando.getTime()) ? null : diaEmTexto(diaCivil(quando, fuso))
  const nome = u.nome ?? 'a clínica escolhida no MedX'
  return desde === null ? `Clínica do MedX: ${nome}.` : `Clínica do MedX: ${nome}, desde ${desde}.`
}
