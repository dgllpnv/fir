import type { TarefasAfetadas } from '@fir/contracts'
import { chamar } from '@/lib/api'

/**
 * A PORTA ÚNICA do orçamento direto na tela (ADR 2026-11-19-orcamento-direto e
 * 2026-12-06-orcamento-pela-nova-tarefa): o "Novo orçamento" da aba Orçamentos
 * e o "Orçamento enviado" da Nova tarefa chegam aqui, e daqui só a
 * `POST /v1/tarefas/orcamentos` — a rota que põe o cartão na Jornada.
 *
 * O formulário é o do cartão (`FormularioDeNovoOrcamento`), e o corpo dele
 * traz a `acao`; esta rota não a recebe (o contrato é `.strict()`).
 */
export function corpoDoOrcamentoDireto(
  pacienteId: string,
  corpoDoFormulario: Record<string, unknown>,
): Record<string, unknown> {
  const { acao: _acao, ...campos } = corpoDoFormulario
  return { pacienteId, ...campos }
}

export const criarOrcamentoDireto = (
  pacienteId: string,
  corpoDoFormulario: Record<string, unknown>,
): Promise<TarefasAfetadas> =>
  chamar<TarefasAfetadas>('v1/tarefas/orcamentos', {
    method: 'POST',
    body: JSON.stringify(corpoDoOrcamentoDireto(pacienteId, corpoDoFormulario)),
  })
