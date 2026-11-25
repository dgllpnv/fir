import type { BancoService } from '../../banco/banco.service'
import type { ClinicaId } from '../../banco/clinica-id'

/**
 * A RETENÇÃO DO MEDX POR GRUPO (spec `medx-o-que-e-desta-clinica` R10, LG-5;
 * dívida D-L4 para o MedX). Um job diário do worker; a regra mora inteira na
 * função `aplicar_retencao_do_medx()` da 0116, que roda no contexto de UMA
 * clínica (`comoIntegracoes`, RLS valendo) e devolve só contagens:
 *
 * - o instantâneo do catálogo do teste, depois de 24 h;
 * - a posse do agendamento, depois que a consulta passou;
 * - o faturamento lido de escolha que deixou de ser a ativa há 90 dias
 *   (inclusive o de antes do filtro, R11.1);
 * - os vínculos de paciente de outra conta, e todos 90 dias depois de a
 *   integração ficar sem conta (a supressão fica, B.7);
 * - as contas do MedX sem integração há 90 dias;
 * - os alertas ao Operador vistos há mais de 90 dias (0122).
 *
 * Reentrante: rodar duas vezes no mesmo dia dá o mesmo banco.
 */
export type ContagemDaRetencao = {
  readonly catalogo: number
  readonly posses: number
  readonly leituras: number
  readonly historicos: number
  readonly vinculos: number
  readonly contas: number
  /** Os alertas ao Operador vistos há mais de 90 dias (0122, R10.1). */
  readonly alertas: number
}

export class RetencaoDoMedx {
  constructor(private readonly banco: BancoService) {}

  async aplicarNaClinica(clinicaId: ClinicaId): Promise<ContagemDaRetencao> {
    return this.banco.comoIntegracoes(clinicaId, async (c) => {
      const r = await c.query<Omit<ContagemDaRetencao, 'alertas'>>('SELECT * FROM aplicar_retencao_do_medx()')
      const l = r.rows[0]
      if (l === undefined) throw new Error('aplicar_retencao_do_medx não devolveu linha')
      // A policy de DELETE da 0122 só alcança o alerta visto há mais de 90
      // dias; a condição repetida aqui é a segunda camada.
      const alertas = await c.query(`DELETE FROM alertas_do_medx WHERE visto_em < now() - interval '90 days'`)
      return { ...l, alertas: alertas.rowCount ?? 0 }
    })
  }
}
