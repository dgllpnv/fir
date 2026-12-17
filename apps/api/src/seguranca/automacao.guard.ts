import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common'
import { pessoaDoAtor } from '../banco/ator'
import { inteiroDoAmbiente } from '../comum/ambiente'
import type { RequisicaoComContexto } from '../comum/contexto'
import {
  AVISO_DE_AUTOMACAO,
  AVISO_DE_IP_RESTRITO,
  type Bloqueio,
  CODIGO_IP_RESTRITO,
  CODIGO_USO_AUTOMATIZADO,
  DetectorDeAutomacao,
  ipMascarado,
  type LimitesDeAutomacao,
} from './detector-de-automacao'

const MINUTO = 60_000

/** Os números e a medição que os justifica: `detector-de-automacao.ts`. */
export const LIMITES_DE_AUTOMACAO: LimitesDeAutomacao = {
  escritas: inteiroDoAmbiente('AUTOMACAO_MAX_ESCRITAS_EM_30S', 30, { min: 1 }),
  janelaDeEscritasMs: 30_000,
  exclusoes: inteiroDoAmbiente('AUTOMACAO_MAX_EXCLUSOES_EM_10S', 8, { min: 1 }),
  janelaDeExclusoesMs: 10_000,
  pausaMs: inteiroDoAmbiente('AUTOMACAO_PAUSA_MINUTOS', 15, { min: 1 }) * MINUTO,
  deteccoesParaRestringirIp: inteiroDoAmbiente('AUTOMACAO_DETECCOES_PARA_RESTRINGIR_IP', 3, {
    min: 1,
  }),
  janelaDeDeteccoesMs: 24 * 60 * MINUTO,
  restricaoDeIpMs: inteiroDoAmbiente('AUTOMACAO_RESTRICAO_DE_IP_MINUTOS', 60, { min: 1 }) * MINUTO,
}

let detector = new DetectorDeAutomacao(LIMITES_DE_AUTOMACAO)

/** Para os testes: zera pausas e restrições sem esperar, e devolve o detector novo. */
export function reiniciarDetectorDeAutomacao(limites = LIMITES_DE_AUTOMACAO): DetectorDeAutomacao {
  detector = new DetectorDeAutomacao(limites)
  return detector
}

const ESCRITAS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** Sair nunca é recusado: pausar quem quer ir embora não protege nada. */
const NUNCA_PAUSADAS: ReadonlySet<string> = new Set(['POST /v1/sair'])

type Requisicao = RequisicaoComContexto & {
  readonly method: string
  readonly url: string
  readonly ip: string
}

/**
 * Freio contra escrita automatizada nas rotas de CLÍNICA (`req.contexto`).
 * Global, depois de `SenhaProvisoriaGuard` e antes de `AutorizacaoGuard`: a
 * escrita recusada por permissão também conta — um script batendo em rota
 * proibida é o mesmo script.
 *
 * A resposta é 429 com `codigo`, e a tela mostra o aviso a partir dele em
 * `lib/api.ts` (um ponto só, como a senha provisória). O mesmo aviso vai para
 * o log da API, uma linha por degrau disparado — sem nome, sem IP inteiro.
 */
@Injectable()
export class AutomacaoGuard implements CanActivate {
  private readonly log = new Logger('Automacao')

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Requisicao>()
    const c = req.contexto
    if (c === undefined || !ESCRITAS.has(req.method)) return true
    const rota = `${req.method} ${req.url.split('?')[0]!.replace(/^\/api/, '')}`
    if (NUNCA_PAUSADAS.has(rota)) return true

    const pessoa = pessoaDoAtor(c.ator) ?? 'suporte'
    const agora = Date.now()
    const v = detector.registrar({
      pessoa: `${c.clinicaId}:${pessoa}`,
      ip: req.ip,
      exclusao: req.method === 'DELETE',
      agora,
    })
    if (v.tipo === 'livre') return true

    const aviso = v.tipo === 'ip-restrito' ? AVISO_DE_IP_RESTRITO : AVISO_DE_AUTOMACAO
    if (v.nova) {
      const regra = v.tipo === 'pausada' ? ` regra=${v.regra ?? '?'}` : ''
      this.log.warn(
        `${aviso} | clinica=${c.clinicaId} pessoa=${pessoa.slice(0, 8)} ` +
          `ip=${ipMascarado(req.ip)}${regra} rota=${rota.replace(/[0-9a-f-]{36}/g, ':id')}`,
      )
    }
    throw new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        codigo: v.tipo === 'ip-restrito' ? CODIGO_IP_RESTRITO : CODIGO_USO_AUTOMATIZADO,
        message: aviso,
        retryAfter: Math.max(1, Math.ceil((v.ate - agora) / 1000)),
      },
      HttpStatus.TOO_MANY_REQUESTS,
    )
  }
}

/** O que está valendo agora — para a tela **Painel interno › Bloqueios**. */
export function bloqueiosDeAutomacao(agora = Date.now()): Bloqueio[] {
  return detector.bloqueios(agora)
}

/** Desfaz um bloqueio pelo id da lista. `null`: já não estava valendo. */
export function liberarBloqueioDeAutomacao(id: string): Bloqueio | null {
  return detector.liberar(id)
}

/** Desfaz todos. Devolve quantos havia valendo. */
export function liberarTodosOsBloqueiosDeAutomacao(agora = Date.now()): number {
  return detector.liberarTudo(agora)
}
