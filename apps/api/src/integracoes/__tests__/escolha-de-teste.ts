import { randomBytes } from 'node:crypto'
import type pg from 'pg'

/**
 * APOIO DE TESTE (nunca importado por código de produção): o que o teste de
 * conexão (T2) e o painel (T3) gravariam para uma integração poder ligar —
 * a conta do MedX, a escolha da unidade e do setor, e a autorização do
 * titular da conta (spec `medx-o-que-e-desta-clinica` R4, R7). Sem isso, as
 * CHECK da 0116 recusam `agenda_ligada` e `faturamento_ligado`.
 *
 * Roda como `fir_migrate` (o dono, que cria a conta direto em
 * `contas_do_medx`); a linha da integração já tem de existir. Passa pelos
 * gatilhos da R3 como qualquer escrita: a conta é nova, então a clínica está
 * sozinha nela e a R2 aceita.
 */
export type EscolhaDeTeste = { readonly contaDoMedxId: string; readonly escolhaId: string }

export type OpcoesDaEscolhaDeTeste = {
  /**
   * A unidade do MedX (id com sinal) e a impressão dela, como o teste de
   * conexão a calcularia (`ImpressoesDeIntegracoes.daUnidade`). Sem ela, um
   * id e uma impressão aleatórios — e a rodada do faturamento, que confere a
   * impressão contra o catálogo (R4), pausaria.
   */
  readonly unidade?: { readonly id: string; readonly impressao: string; readonly nome?: string }
  /**
   * O faturamento desta escolha já foi lido inteiro (`faturamento_escolha_lida
   * = escolha_id`): o teste que semeia linhas de leitura à mão. Sem isso, a
   * escolha nova está com a releitura pendente (NG-8) e nenhum dia conta.
   */
  readonly lida?: boolean
}

export async function escolherNoMedxParaTeste(
  cliente: pg.ClientBase,
  clinicaId: string,
  ligar: { readonly agenda?: boolean; readonly faturamento?: boolean } = {},
  conta?: string,
  opcoes: OpcoesDaEscolhaDeTeste = {},
): Promise<EscolhaDeTeste> {
  const contaDoMedxId =
    conta ?? (await cliente.query<{ id: string }>('INSERT INTO contas_do_medx DEFAULT VALUES RETURNING id')).rows[0]!.id
  const r = await cliente.query<{ escolha_id: string }>(
    `UPDATE integracoes_da_clinica SET
       usuario_externo_id = coalesce(usuario_externo_id, 'usuario-de-teste'),
       conta_do_medx_id = $2,
       unidade_externa_id = $3, unidade_nome = $7, unidade_cidade = 'Salvador - BA',
       impressao_da_unidade = $4,
       setor_id = $3, setor_nome = 'Setor de teste',
       autorizacao_titular_nome = 'Titular de teste', autorizacao_assinada_por = 'Titular de teste',
       autorizacao_em = '2026-11-24', autorizacao_versao = 'v2', autorizacao_conta_do_medx_id = $2,
       agenda_ligada = coalesce($5, agenda_ligada),
       faturamento_ligado = coalesce($6, faturamento_ligado)
     WHERE clinica_id = $1
     RETURNING escolha_id`,
    [
      clinicaId,
      contaDoMedxId,
      // Um id por chamada: a mesma unidade em duas clínicas de teste seria
      // recusada pela exclusividade (R4), como deve.
      opcoes.unidade?.id ?? String(1 + (randomBytes(3).readUIntBE(0, 3) % 1_000_000)),
      opcoes.unidade?.impressao ?? randomBytes(32).toString('hex'),
      ligar.agenda ?? null,
      ligar.faturamento ?? null,
      opcoes.unidade?.nome ?? 'Unidade de teste',
    ],
  )
  const escolhaId = r.rows[0]?.escolha_id
  if (escolhaId === undefined) throw new Error('escolherNoMedxParaTeste: a clínica não tem linha de integração')
  if (opcoes.lida === true) {
    await cliente.query('UPDATE integracoes_da_clinica SET faturamento_escolha_lida = escolha_id WHERE clinica_id = $1', [clinicaId])
  }
  return { contaDoMedxId, escolhaId }
}
