/**
 * O protocolo entre `desbloquear.js` e a API (ver `canal-de-desbloqueio.ts`).
 * Módulo sem dependência nenhuma: o comando não carrega o Nest para escrever
 * um arquivo e mandar um sinal.
 */
export const PASTA_DO_DESBLOQUEIO = process.env['DESBLOQUEIO_PASTA'] ?? '/tmp/fir-desbloqueio'

export type PedidoDeDesbloqueio = {
  readonly nonce: string
  readonly acao: 'listar' | 'liberar' | 'todos'
  readonly id?: string
}

export type LinhaDeBloqueio = {
  readonly id: string
  readonly tipo: 'pessoa' | 'ip'
  readonly clinica: string
  /** Início do id da pessoa (como no log), ou o IP mascarado. */
  readonly alvo: string
  readonly minutosRestantes: number
}

export type RespostaDeDesbloqueio =
  | { readonly nonce: string; readonly ok: true; readonly bloqueios: LinhaDeBloqueio[] }
  | { readonly nonce: string; readonly ok: true; readonly liberados: number }
  | { readonly nonce: string; readonly ok: false; readonly erro: string }
