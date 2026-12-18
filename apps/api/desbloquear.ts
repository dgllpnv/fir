/**
 * **DESBLOQUEAR** — libera quem o detector de uso automatizado pausou, ou o
 * IP que ele restringiu (ADR 2026-12-17). Roda DENTRO do container da API:
 *
 *   docker exec firmaregestao-api-1 node desbloquear.js            # lista
 *   docker exec firmaregestao-api-1 node desbloquear.js <id>       # libera um
 *   docker exec firmaregestao-api-1 node desbloquear.js todos      # libera todos
 *
 * Ponto de entrada de deploy, nunca uma rota. Como funciona: ver
 * `src/seguranca/canal-de-desbloqueio.ts`.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  type LinhaDeBloqueio,
  PASTA_DO_DESBLOQUEIO,
  type PedidoDeDesbloqueio,
  type RespostaDeDesbloqueio,
} from './src/seguranca/protocolo-de-desbloqueio'

const pasta = PASTA_DO_DESBLOQUEIO
const arg = process.argv[2]
const acao: PedidoDeDesbloqueio['acao'] =
  arg === undefined ? 'listar' : arg === 'todos' ? 'todos' : 'liberar'
const pedido: PedidoDeDesbloqueio =
  acao === 'liberar' ? { nonce: randomUUID(), acao, id: arg! } : { nonce: randomUUID(), acao }

const sair = (msg: string, codigo = 1): never => {
  process.stdout.write(`${msg}\n`)
  process.exit(codigo)
}

if (!existsSync(join(pasta, 'api.pid'))) sair('A API não abriu o canal (ela está de pé?).')
const pid = Number(readFileSync(join(pasta, 'api.pid'), 'utf8'))

rmSync(join(pasta, 'resposta.json'), { force: true })
writeFileSync(join(pasta, 'pedido.json'), JSON.stringify(pedido))
try {
  process.kill(pid, 'SIGUSR2')
} catch {
  sair(`Não consegui falar com a API (pid ${pid}).`)
}

const mostrar = (b: LinhaDeBloqueio): string =>
  `${b.id}  ${b.tipo === 'ip' ? 'IP    ' : 'pessoa'}  ${b.alvo.padEnd(12)}  clinica=${b.clinica}  acaba em ${b.minutosRestantes} min`

const inicio = Date.now()
const esperar = (): void => {
  let r: RespostaDeDesbloqueio | null = null
  try {
    r = JSON.parse(readFileSync(join(pasta, 'resposta.json'), 'utf8')) as RespostaDeDesbloqueio
  } catch {
    r = null
  }
  if (r === null || r.nonce !== pedido.nonce) {
    if (Date.now() - inicio > 5_000) sair('A API não respondeu em 5 s.')
    setTimeout(esperar, 100)
    return
  }
  if (!r.ok) return sair(r.erro)
  if ('bloqueios' in r) {
    if (r.bloqueios.length === 0) return sair('Nenhum bloqueio valendo agora.', 0)
    return sair(
      `${r.bloqueios.map(mostrar).join('\n')}\n\nPara liberar: node desbloquear.js <id>  |  todos`,
      0,
    )
  }
  return sair(r.liberados === 1 ? '1 bloqueio liberado.' : `${r.liberados} bloqueios liberados.`, 0)
}
esperar()
