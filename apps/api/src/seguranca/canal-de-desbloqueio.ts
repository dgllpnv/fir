import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Logger } from '@nestjs/common'
import {
  bloqueiosDeAutomacao,
  liberarBloqueioDeAutomacao,
  liberarTodosOsBloqueiosDeAutomacao,
} from './automacao.guard'
import { ipMascarado } from './detector-de-automacao'
import {
  type LinhaDeBloqueio,
  PASTA_DO_DESBLOQUEIO,
  type PedidoDeDesbloqueio,
  type RespostaDeDesbloqueio,
} from './protocolo-de-desbloqueio'

/**
 * **O DESBLOQUEIO, POR LINHA DE COMANDO — e só por ela.**
 *
 * Os bloqueios do detector vivem na memória da API, então desfazê-los exige
 * falar com o PROCESSO. Rota HTTP nenhuma: o repositório é público, um
 * caminho "secreto" no código não é segredo, e uma rota a mais é superfície a
 * mais. O canal é local ao container:
 *
 *   1. `desbloquear.js` (rodado com `docker exec`) grava `pedido.json` nesta
 *      pasta e manda `SIGUSR2` ao processo da API (o pid está em `api.pid`);
 *   2. a API lê o pedido, executa e grava `resposta.json`.
 *
 * Quem alcança isto é quem tem `docker exec` no servidor — o mesmo que já
 * pode reiniciar a API, o que também libera tudo.
 */
const log = new Logger('Automacao')

function linhas(agora: number): LinhaDeBloqueio[] {
  return bloqueiosDeAutomacao(agora).map((b) => ({
    id: b.id,
    tipo: b.tipo,
    clinica: b.clinicaId,
    alvo: b.tipo === 'ip' ? ipMascarado(b.ip) : (b.pessoaId ?? 'suporte').slice(0, 8),
    minutosRestantes: Math.max(1, Math.ceil((b.ate - agora) / 60_000)),
  }))
}

/** Executa UM pedido. Separado do sinal para ser testável em qualquer sistema. */
export function executarPedido(p: PedidoDeDesbloqueio, agora = Date.now()): RespostaDeDesbloqueio {
  if (p.acao === 'listar') return { nonce: p.nonce, ok: true, bloqueios: linhas(agora) }
  if (p.acao === 'todos') {
    const liberados = liberarTodosOsBloqueiosDeAutomacao(agora)
    log.log(`Todos os bloqueios liberados pela linha de comando | liberados=${liberados}`)
    return { nonce: p.nonce, ok: true, liberados }
  }
  const b = p.id ? liberarBloqueioDeAutomacao(p.id) : null
  if (b === null) return { nonce: p.nonce, ok: false, erro: 'Este bloqueio já não está valendo.' }
  const alvo =
    b.tipo === 'ip' ? `ip=${ipMascarado(b.ip)}` : `pessoa=${(b.pessoaId ?? 'suporte').slice(0, 8)}`
  log.log(`Bloqueio liberado pela linha de comando | tipo=${b.tipo} clinica=${b.clinicaId} ${alvo}`)
  return { nonce: p.nonce, ok: true, liberados: 1 }
}

function lerPedido(pasta: string): PedidoDeDesbloqueio | null {
  try {
    const v: unknown = JSON.parse(readFileSync(join(pasta, 'pedido.json'), 'utf8'))
    if (typeof v !== 'object' || v === null) return null
    const { nonce, acao, id } = v as Record<string, unknown>
    if (typeof nonce !== 'string') return null
    if (acao !== 'listar' && acao !== 'liberar' && acao !== 'todos') return null
    return typeof id === 'string' ? { nonce, acao, id } : { nonce, acao }
  } catch {
    return null
  }
}

/** Lê o pedido da pasta e grava a resposta (troca atômica: quem lê nunca vê meio arquivo). */
export function atenderPedido(pasta = PASTA_DO_DESBLOQUEIO): void {
  const pedido = lerPedido(pasta)
  if (pedido === null) return
  const temp = join(pasta, 'resposta.json.tmp')
  writeFileSync(temp, JSON.stringify(executarPedido(pedido)))
  renameSync(temp, join(pasta, 'resposta.json'))
}

/** Chamado UMA vez, por `main.ts`, quando a API sobe de verdade (não nos testes). */
export function abrirCanalDeDesbloqueio(pasta = PASTA_DO_DESBLOQUEIO): void {
  try {
    mkdirSync(pasta, { recursive: true, mode: 0o700 })
    writeFileSync(join(pasta, 'api.pid'), String(process.pid))
  } catch (e) {
    log.warn(`Canal de desbloqueio indisponível: ${(e as Error).message}`)
    return
  }
  process.on('SIGUSR2', () => {
    try {
      atenderPedido(pasta)
    } catch (e) {
      log.warn(`Pedido de desbloqueio falhou: ${(e as Error).message}`)
    }
  })
}
