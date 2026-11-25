import type { TipoDeAlertaDoMedx } from '@fir/contracts'
import type pg from 'pg'
import type { BancoService } from '../../banco/banco.service'
import type { ClinicaId } from '../../banco/clinica-id'

/**
 * OS ALERTAS AO OPERADOR (spec `medx-o-que-e-desta-clinica` R10.1, LG R-1;
 * ticket T6c; migration 0122).
 *
 * Um ponto só por onde o worker e o painel alertam. O alerta é a linha da
 * clínica onde o evento aconteceu, com o TIPO e nada mais: a frase que o
 * Operador lê é fixa e mora aqui. Nenhum nome de unidade, de setor, de
 * paciente ou de outra clínica — nem no banco, nem na resposta.
 *
 * Um aberto por clínica e tipo (índice `alerta_do_medx_aberto_unico`): o
 * evento repetido soma uma ocorrência e move o último instante. Reentrante no
 * sentido que importa: rodar a mesma rodada duas vezes não cria dois alertas.
 */
export const MENSAGENS_DOS_ALERTAS_DO_MEDX: Readonly<Record<TipoDeAlertaDoMedx, string>> = {
  rodada_fora_do_filtro:
    'Uma rodada do MedX foi abortada: o MedX devolveu itens de fora do setor ou da clínica do MedX escolhidos. Nada foi gravado. Confira o filtro antes da próxima rodada.',
  chave_da_conta_trocada:
    'A chave da conta do MedX foi trocada nesta clínica. As outras clínicas da conta ficam pausadas até o teste verde desta.',
  troca_de_escolha: 'A clínica do MedX ou o setor da agenda desta clínica foi trocado.',
  mudanca_de_conta:
    'Esta clínica mudou de conta do MedX. A autorização do titular da conta anterior não vale para a nova.',
  conta_ambigua:
    'Conta do MedX ambígua: as unidades vistas no teste pertencem a duas contas. Nada foi juntado; resolva antes de ligar.',
  conta_em_clinica_nova: 'A mesma conta do MedX foi ligada nesta clínica, que é nova na conta.',
}

/** Dentro da transação de quem alerta: o alerta nasce (ou se repete) com o que a transação gravar. */
export async function alertarOperador(c: pg.PoolClient, clinicaId: ClinicaId, tipo: TipoDeAlertaDoMedx): Promise<void> {
  // `clinicaId` escrito, além da RLS (que confere o mesmo pela policy).
  await c.query(
    `INSERT INTO alertas_do_medx (clinica_id, tipo) VALUES ($1, $2)
     ON CONFLICT (clinica_id, tipo) WHERE visto_em IS NULL
     DO UPDATE SET ultima_em = now(), ocorrencias = alertas_do_medx.ocorrencias + 1`,
    [clinicaId, tipo],
  )
}

/**
 * Numa transação própria, para o evento que aborta a transação de quem o viu
 * (a rodada que lançou antes de gravar). Falhar ao alertar não derruba quem
 * alertou: o `console.warn` com o id já foi escrito, e só o código vai ao log.
 */
export async function alertarOperadorAParte(
  banco: BancoService,
  clinicaId: ClinicaId,
  tipo: TipoDeAlertaDoMedx,
): Promise<void> {
  try {
    await banco.comoIntegracoes(clinicaId, (c) => alertarOperador(c, clinicaId, tipo))
  } catch (e) {
    const codigo = (e as { code?: unknown }).code
    console.error(`[integracoes] clínica ${clinicaId}: o alerta ${tipo} não foi gravado (${typeof codigo === 'string' ? codigo : 'erro'})`)
  }
}
