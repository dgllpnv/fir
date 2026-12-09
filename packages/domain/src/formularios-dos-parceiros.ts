import {
  type FrenteDaPlanilha,
  type PlanilhaInterpretada,
  envioDaSemana,
  semanaDoEnvio,
} from './planilhas-indicadores'

/**
 * **FORMULÁRIOS DOS PARCEIROS NA TAREFA** (W3; ADR 2026-12-07).
 *
 * A tarefa semanal "Enviar os formulários semanais aos parceiros" tem uma
 * caixa por frente. Esta é a regra que diz, para cada frente, se o parceiro
 * JÁ RESPONDEU o formulário da semana da tarefa — lida da planilha do
 * cliente, que é onde o Google Forms grava as respostas.
 *
 * Pura: recebe a última fotografia da planilha (o `resultado` gravado pelo
 * worker) e devolve um fato. Quem lê é o servidor; a tela só mostra.
 */

export type SituacaoDoFormulario = 'respondido' | 'nao_respondido' | 'sem_planilha' | 'sem_aba'

export type RespostaDoFormulario = {
  readonly situacao: SituacaoDoFormulario
  /** Instante UTC (ISO) do envio considerado; `null` quando não respondeu ou sem carimbo. */
  readonly respondidoEm: string | null
}

/**
 * A semana de que a tarefa fala: a mesma partição dos envios da planilha
 * (`semanaDoEnvio`). A tarefa de sexta, 04/12, cobra a semana que começou
 * na segunda, 30/11 — e o parceiro que responde na sexta, no sábado ou na
 * segunda de manhã (o prazo do modelo de mensagem) cai nessa mesma semana.
 * A tarefa de validação de segunda, 07/12, também fala de 30/11.
 *
 * Uma regra só: escrever outra janela aqui faria a tarefa dizer "respondido"
 * para um envio que a aba Indicadores conta noutra semana.
 */
export const semanaDaTarefaDoFormulario = (prazo: string): string => semanaDoEnvio(prazo)

/**
 * O parceiro da frente respondeu na semana?
 *
 * - `sem_planilha`: o cliente não tem planilha, ou ela nunca foi lida — não
 *   há como saber, e a tela diz isso em vez de "não respondeu";
 * - `respondido`: há um envio daquela semana na aba da frente (o mais
 *   recente, como em `envioDaSemana`);
 * - `sem_aba`: a planilha foi lida, mas não tem a aba daquela frente (ou
 *   ela não foi reconhecida). O formulário do parceiro pode gravar noutro
 *   lugar: dizer "não respondeu" levaria a cobrar quem respondeu;
 * - `nao_respondido`: a aba da frente foi lida e não há envio da semana.
 */
export function respostaDoFormulario(
  planilha: PlanilhaInterpretada | null,
  frente: FrenteDaPlanilha,
  semana: string,
): RespostaDoFormulario {
  if (planilha === null) return { situacao: 'sem_planilha', respondidoEm: null }
  const aba = planilha.abas.find((a) => a.frente === frente)
  if (aba === undefined || aba.titulo === null) return { situacao: 'sem_aba', respondidoEm: null }
  const envio = envioDaSemana(aba, semana)
  if (envio === null) return { situacao: 'nao_respondido', respondidoEm: null }
  return { situacao: 'respondido', respondidoEm: envio.carimbo }
}
