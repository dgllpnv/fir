import type pg from 'pg'
import type { ClinicaId } from '../banco/clinica-id'

/**
 * A PROPOSTA "N consultas saíram do filtro da agenda" (spec
 * `medx-o-que-e-desta-clinica` R5, NG-7 b), num lugar só.
 *
 * Quem a usa: a conciliação (`sincronizacao.ts`), que conta e libera a posse a
 * cada rodada, e a rota do balcão (`revisao-da-agenda.service.ts`), que lista
 * e decide. Duas cópias da condição são como a lista passa a mostrar o que a
 * contagem já não conta — ou a posse fica presa a uma consulta que a recepção
 * já decidiu.
 *
 * "Na proposta" é: compromisso do MedX que saiu do filtro porque a CLÍNICA
 * trocou de setor (`filtro_mudou`), ainda no futuro, ninguém decidiu manter
 * sem agenda, e o cartão continua aberto em agendado ou confirmado. Todo o
 * resto que saiu do filtro já está decidido — excluído, movido, mantido, ou a
 * consulta passou — e a posse dele é liberada.
 *
 * `coalesce(…, false)`: o cartão sem etapa ("Conferir esta consulta") dá
 * `NULL` em `etapa IN (…)`, e `NOT NULL` não liberaria a posse dele nunca.
 *
 * Os aliases são fixos: `ce` (`compromissos_externos`) e `t` (`tarefas`).
 */
export const naPropostaDoFiltro = (agora: string): string => `coalesce((
      ce.mantido_sem_agenda_em IS NULL AND ce.inicio >= ${agora}
      AND t.excluida_em IS NULL AND t.status = 'aberta'
      AND t.etapa IN ('agendado', 'confirmado')), false)`

/** Saiu do filtro pela troca de setor da clínica (NG-7 b). Aliases como acima. */
export const SAIU_DO_FILTRO = `ce.provedor = 'medx' AND ce.fora_do_filtro_motivo = 'filtro_mudou'`

/**
 * Libera a posse de tudo o que saiu do filtro e já não está na proposta: a
 * partir daí a clínica que lê o setor pode criar o cartão dela (R5, "A posse é
 * liberada"). Só apaga linhas DESTA clínica — o filtro escrito, além da RLS.
 * Reentrante: rodar duas vezes apaga o mesmo, e na segunda nada.
 */
export async function liberarPosseDoQueSaiuDoFiltro(
  c: pg.PoolClient,
  clinicaId: ClinicaId,
  agora: Date,
): Promise<void> {
  await c.query(
    `DELETE FROM posse_de_agendamento_externo p
      USING compromissos_externos ce JOIN tarefas t ON t.id = ce.tarefa_id
      WHERE p.clinica_id = $1 AND ce.clinica_id = $1 AND p.provedor = 'medx'
        AND p.uid_externo = ce.uid_externo
        AND ${SAIU_DO_FILTRO}
        AND NOT ${naPropostaDoFiltro('$2')}`,
    [clinicaId, agora],
  )
}

/** Quantas consultas estão na proposta — o `foraDoFiltro` do resumo. */
export async function contarPropostaDoFiltro(c: pg.PoolClient, agora: Date): Promise<number> {
  const n = await c.query<{ n: string }>(
    `SELECT count(*)::text AS n
       FROM compromissos_externos ce JOIN tarefas t ON t.id = ce.tarefa_id
      WHERE ${SAIU_DO_FILTRO} AND ${naPropostaDoFiltro('$1')}`,
    [agora],
  )
  return Number(n.rows[0]?.n ?? 0)
}
