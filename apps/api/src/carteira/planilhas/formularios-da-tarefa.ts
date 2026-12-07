import type { FormularioDaFrente } from '@fir/contracts'
import {
  type FrenteDaPlanilha,
  type PlanilhaInterpretada,
  diaCivil,
  horaCivil,
  respostaDoFormulario,
  semanaDaTarefaDoFormulario,
  telefoneParaWhatsApp,
} from '@fir/domain'
import type pg from 'pg'
import { FUSO_DA_CARTEIRA } from '../fuso-da-carteira'
import { planilhaDoJson } from './planilhas-carteira.service'

/**
 * **OS FORMULÁRIOS DOS PARCEIROS NA TAREFA** (W3; ADR
 * 2026-12-07-formularios-dos-parceiros-na-tarefa).
 *
 * Duas metades, as duas sobre a MESMA regra pura (`respostaDoFormulario`):
 *  - a leitura: para cada caixa com frente, se o parceiro respondeu na semana
 *    da tarefa, quando, e o que a tela precisa para cobrar;
 *  - a marcação: depois de cada leitura da planilha, o worker marca as
 *    caixas das tarefas de ENVIO cujo parceiro respondeu.
 *
 * Nada aqui devolve número da planilha nem telefone: só instantes e fatos.
 */

const emInstante = (d: Date | string | null): { dia: string; hora: string } | null => {
  if (d === null) return null
  const x = typeof d === 'string' ? new Date(d) : d
  if (Number.isNaN(x.getTime())) return null
  return { dia: diaCivil(x, FUSO_DA_CARTEIRA), hora: horaCivil(x, FUSO_DA_CARTEIRA) }
}

type LinhaDoItem = {
  item_id: string
  frente: FrenteDaPlanilha
  tarefa_id: string
  prazo: string
  cliente_id: string
  resultado: unknown
  lida_em: Date | null
  parceiro: string | null
  whatsapp: string | null
  nao_contatar: boolean | null
  ultimo_envio: Date | null
}

/**
 * O formulário de cada caixa com frente das tarefas pedidas, por id do item.
 * Caixa sem frente, ou de tarefa sem cliente, fica de fora (sai `null`).
 *
 * Roda na transação de quem chama, com o RLS de quem chama: a planilha e os
 * parceiros de um cliente de outro grupo não aparecem.
 */
export async function formulariosDasTarefas(
  c: pg.PoolClient,
  tarefaIds: readonly string[],
): Promise<Map<string, FormularioDaFrente>> {
  const mapa = new Map<string, FormularioDaFrente>()
  if (tarefaIds.length === 0) return mapa
  const r = await c.query<LinhaDoItem>(
    `SELECT i.id AS item_id, i.frente, t.id AS tarefa_id, t.prazo::text AS prazo,
            coalesce(i.cliente_carteira_id, t.cliente_carteira_id) AS cliente_id,
            pl.resultado, pl.lida_em,
            pa.nome AS parceiro, pa.whatsapp, pa.nao_contatar,
            (SELECT max(e.enviada_em) FROM envios_de_mensagem e
              WHERE e.tarefa_interna_id = t.id AND e.frente = i.frente) AS ultimo_envio
       FROM itens_de_tarefa_interna i
       JOIN tarefas_internas t ON t.id = i.tarefa_interna_id
       LEFT JOIN planilhas_do_cliente pl ON pl.cliente_carteira_id = coalesce(i.cliente_carteira_id, t.cliente_carteira_id)
       LEFT JOIN parceiros_do_cliente pa
              ON pa.cliente_carteira_id = coalesce(i.cliente_carteira_id, t.cliente_carteira_id) AND pa.frente = i.frente
      WHERE i.tarefa_interna_id = ANY($1) AND i.frente IS NOT NULL
        AND coalesce(i.cliente_carteira_id, t.cliente_carteira_id) IS NOT NULL`,
    [tarefaIds],
  )
  for (const l of r.rows) {
    // Nunca lida = sem fotografia: "não respondeu" seria uma afirmação sem base.
    const planilha = l.lida_em === null ? null : planilhaDoJson(l.resultado)
    const resposta = respostaDoFormulario(planilha, l.frente, semanaDaTarefaDoFormulario(l.prazo))
    mapa.set(l.item_id, {
      situacao: resposta.situacao,
      respondidoEm: emInstante(resposta.respondidoEm),
      lidaEm: planilha === null ? null : emInstante(l.lida_em),
      parceiro: l.parceiro?.trim() || null,
      temWhatsapp: telefoneParaWhatsApp(l.whatsapp) !== null,
      naoContatar: l.nao_contatar === true,
      ultimoEnvioEm: emInstante(l.ultimo_envio),
    })
  }
  return mapa
}

/**
 * Depois de ler a planilha de um cliente: marca as caixas das tarefas de
 * ENVIO ainda abertas cujo parceiro respondeu na semana da tarefa, e conclui
 * a tarefa quando não sobra caixa — o mesmo "o último item conclui" de
 * `marcarItem`.
 *
 * Só marca, nunca desmarca: a caixa marcada à mão, ou por uma leitura
 * anterior, é de quem marcou. E só nas tarefas de envio — a de validação
 * ("frentes") é a pessoa conferindo se os dados vieram certos, e isso a
 * planilha não sabe.
 *
 * Roda como `sistema` (a trilha do painel registra o ator). Devolve quantas
 * caixas marcou.
 */
export async function marcarFormulariosRespondidos(
  c: pg.PoolClient,
  clienteCarteiraId: string,
  planilha: PlanilhaInterpretada,
): Promise<number> {
  const r = await c.query<{ item_id: string; frente: FrenteDaPlanilha; tarefa_id: string; prazo: string }>(
    `SELECT i.id AS item_id, i.frente, t.id AS tarefa_id, t.prazo::text AS prazo
       FROM itens_de_tarefa_interna i
       JOIN tarefas_internas t ON t.id = i.tarefa_interna_id
       JOIN rotinas_internas r ON r.id = t.rotina_interna_id
      WHERE t.cliente_carteira_id = $1 AND t.status = 'pendente' AND r.envio
        AND i.frente IS NOT NULL AND NOT i.feito
      FOR UPDATE OF t, i`,
    [clienteCarteiraId],
  )
  const respondidos = r.rows.filter(
    (l) => respostaDoFormulario(planilha, l.frente, semanaDaTarefaDoFormulario(l.prazo)).situacao === 'respondido',
  )
  if (respondidos.length === 0) return 0
  await c.query(
    `UPDATE itens_de_tarefa_interna
        SET feito = true, feito_em = now(), feito_por_usuario_gestao_id = NULL
      WHERE id = ANY($1) AND NOT feito`,
    [respondidos.map((l) => l.item_id)],
  )
  await c.query(
    `UPDATE tarefas_internas t
        SET status = 'concluida', concluida_em = now(), atualizada_em = now()
      WHERE t.id = ANY($1) AND t.status = 'pendente'
        AND NOT EXISTS (SELECT 1 FROM itens_de_tarefa_interna i WHERE i.tarefa_interna_id = t.id AND NOT i.feito)`,
    [[...new Set(respondidos.map((l) => l.tarefa_id))]],
  )
  return respondidos.length
}
