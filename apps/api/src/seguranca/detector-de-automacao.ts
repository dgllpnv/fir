import { randomUUID } from 'node:crypto'

/**
 * **Detector de uso automatizado** — script no Console, agente de IA no
 * navegador, qualquer laço que escreva mais rápido do que uma pessoa na tela.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * O QUE ELE PEGA, E O QUE ELE NÃO TEM COMO PEGAR
 *
 * Um script rodado no navegador de quem está logado usa a MESMA sessão e o
 * MESMO caminho (`/api/v1/...`) da tela. Não há cabeçalho, token ou detecção
 * de DevTools que separe os dois sem ser contornado em minutos. O que separa é
 * o RITMO: medido em produção (14–17/12/2026), o pico de uma pessoa na tela é
 * de 11 escritas em 30 s e 5 exclusões em 10 s (cliques repetidos); as
 * rajadas de script foram de 30 exclusões em 5 s e 210 transferências num
 * minuto. Os limites ficam com folga de quase 3× sobre o uso real.
 *
 * Um agente que clica devagar, como gente, passa — e esse também não faz
 * estrago em massa, que é o risco.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * DOIS DEGRAUS
 *
 *  1. **Pausa da pessoa** (15 min): toda escrita dela é recusada. A leitura
 *     segue — a tela continua aberta e mostra o aviso.
 *  2. **Restrição do IP** (60 min), na 3ª detecção do mesmo IP em 24 h: toda
 *     escrita a partir daquele IP é recusada, de qualquer pessoa. Numa clínica
 *     a recepção inteira costuma sair pelo mesmo IP — é por isso que só vem
 *     com persistência, e só para escrita.
 *
 * Em memória, por processo, como o `LimitePorOrigem` do login: reiniciar a API
 * zera tudo, e duas réplicas dobrariam os limites. É controle de atrito com
 * aviso e registro, não firewall.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * DESBLOQUEIO
 *
 * Tão fácil quanto o bloqueio: `bloqueios()` lista o que está valendo e
 * `liberar(id)` / `liberarTudo()` desfazem — é o que a tela
 * **Painel interno › Bloqueios** chama. Liberar zera também as contagens,
 * para a próxima escrita não disparar o mesmo degrau de novo.
 */

export const AVISO_DE_AUTOMACAO =
  'Por questões de segurança, o uso de scripts e similares é restrito. ' +
  'Suas alterações foram pausadas por 15 minutos. ' +
  'Se houver persistência, o IP será restringido.'

export const AVISO_DE_IP_RESTRITO =
  'Por questões de segurança, o uso de scripts e similares é restrito. ' +
  'Por persistência, as alterações a partir deste IP estão restritas por 60 minutos.'

export const CODIGO_USO_AUTOMATIZADO = 'USO_AUTOMATIZADO'
export const CODIGO_IP_RESTRITO = 'IP_RESTRITO'

export type LimitesDeAutomacao = {
  readonly escritas: number
  readonly janelaDeEscritasMs: number
  readonly exclusoes: number
  readonly janelaDeExclusoesMs: number
  readonly pausaMs: number
  readonly deteccoesParaRestringirIp: number
  readonly janelaDeDeteccoesMs: number
  readonly restricaoDeIpMs: number
}

export type Escrita = {
  /** `clinicaId:pessoaId` — a pausa é da pessoa NAQUELA clínica. */
  readonly pessoa: string
  readonly ip: string
  readonly exclusao: boolean
  readonly agora: number
}

/**
 * `nova` é verdadeiro só na requisição que DISPAROU o degrau: é ela que vai
 * para o log. As seguintes, recusadas pelo mesmo degrau, não repetem a linha.
 */
export type Veredito =
  | { readonly tipo: 'livre' }
  | {
      readonly tipo: 'pausada'
      readonly ate: number
      readonly nova: boolean
      readonly regra: 'escritas' | 'exclusoes' | null
    }
  | { readonly tipo: 'ip-restrito'; readonly ate: number; readonly nova: boolean }

/**
 * Um bloqueio valendo, para o painel. `id` é opaco e sorteado: o IP inteiro
 * não precisa sair do processo para alguém poder liberá-lo.
 */
export type Bloqueio =
  | {
      readonly tipo: 'pessoa'
      readonly id: string
      readonly clinicaId: string
      /** `null` quando quem foi pausado era o suporte, não uma pessoa. */
      readonly pessoaId: string | null
      readonly ate: number
    }
  | {
      readonly tipo: 'ip'
      readonly id: string
      readonly ip: string
      /** A clínica da escrita que disparou a restrição. */
      readonly clinicaId: string
      readonly ate: number
    }

type Valendo = { readonly ate: number; readonly id: string; readonly clinicaId: string }

/** Teto de chaves guardadas em cada mapa, contra crescimento sem fim. */
const MAX_CHAVES = 10_000

const clinicaDaChave = (pessoa: string): string => pessoa.split(':')[0] ?? ''

export class DetectorDeAutomacao {
  private readonly escritas = new Map<string, number[]>()
  private readonly exclusoes = new Map<string, number[]>()
  private readonly pausas = new Map<string, Valendo>()
  private readonly deteccoesPorIp = new Map<string, number[]>()
  private readonly ipsRestritos = new Map<string, Valendo>()

  constructor(
    private readonly limites: LimitesDeAutomacao,
    private readonly novoId: () => string = randomUUID,
  ) {}

  /** O que está valendo AGORA, o que termina antes primeiro. */
  bloqueios(agora: number): Bloqueio[] {
    const saida: Bloqueio[] = []
    for (const [chave, v] of this.pausas) {
      if (v.ate <= agora) continue
      const pessoa = chave.slice(chave.indexOf(':') + 1)
      saida.push({
        tipo: 'pessoa',
        id: v.id,
        clinicaId: v.clinicaId,
        pessoaId: pessoa === 'suporte' ? null : pessoa,
        ate: v.ate,
      })
    }
    for (const [ip, v] of this.ipsRestritos) {
      if (v.ate > agora) saida.push({ tipo: 'ip', id: v.id, ip, clinicaId: v.clinicaId, ate: v.ate })
    }
    return saida.sort((a, b) => a.ate - b.ate)
  }

  /**
   * Desfaz UM bloqueio e zera as contagens dele: a pessoa liberada volta sem
   * rajada herdada, e o IP liberado volta com zero detecções — senão a
   * próxima pausa de qualquer pessoa ali restringiria o IP de novo na hora.
   * Devolve o que foi liberado, ou `null` se o id não está (mais) valendo.
   */
  liberar(id: string): Bloqueio | null {
    for (const [chave, v] of this.pausas) {
      if (v.id !== id) continue
      this.pausas.delete(chave)
      this.escritas.delete(chave)
      this.exclusoes.delete(chave)
      const pessoa = chave.slice(chave.indexOf(':') + 1)
      return {
        tipo: 'pessoa',
        id,
        clinicaId: v.clinicaId,
        pessoaId: pessoa === 'suporte' ? null : pessoa,
        ate: v.ate,
      }
    }
    for (const [ip, v] of this.ipsRestritos) {
      if (v.id !== id) continue
      this.ipsRestritos.delete(ip)
      this.deteccoesPorIp.delete(ip)
      return { tipo: 'ip', id, ip, clinicaId: v.clinicaId, ate: v.ate }
    }
    return null
  }

  /** Desfaz tudo — pausas, restrições e contagens. Devolve quantos havia valendo. */
  liberarTudo(agora: number): number {
    const valendo = this.bloqueios(agora).length
    this.pausas.clear()
    this.ipsRestritos.clear()
    this.deteccoesPorIp.clear()
    this.escritas.clear()
    this.exclusoes.clear()
    return valendo
  }

  registrar(e: Escrita): Veredito {
    const { agora } = e

    const ip = this.ipsRestritos.get(e.ip)
    if (ip !== undefined && ip.ate > agora) return { tipo: 'ip-restrito', ate: ip.ate, nova: false }

    const pausa = this.pausas.get(e.pessoa)
    if (pausa !== undefined && pausa.ate > agora) {
      return { tipo: 'pausada', ate: pausa.ate, nova: false, regra: null }
    }

    const acimaDasEscritas =
      this.marcar(this.escritas, e.pessoa, agora, this.limites.janelaDeEscritasMs) >
      this.limites.escritas
    const acimaDasExclusoes =
      e.exclusao &&
      this.marcar(this.exclusoes, e.pessoa, agora, this.limites.janelaDeExclusoesMs) >
        this.limites.exclusoes
    if (!acimaDasEscritas && !acimaDasExclusoes) return { tipo: 'livre' }

    // Detecção nova. A contagem recomeça do zero depois da pausa: quem volta
    // ao ritmo de gente não herda a rajada de antes.
    this.escritas.delete(e.pessoa)
    this.exclusoes.delete(e.pessoa)

    const deteccoes = this.marcar(
      this.deteccoesPorIp,
      e.ip,
      agora,
      this.limites.janelaDeDeteccoesMs,
    )
    if (deteccoes >= this.limites.deteccoesParaRestringirIp) {
      const ate = agora + this.limites.restricaoDeIpMs
      this.ipsRestritos.set(e.ip, { ate, id: this.novoId(), clinicaId: clinicaDaChave(e.pessoa) })
      this.deteccoesPorIp.delete(e.ip)
      this.podar(this.ipsRestritos, agora)
      return { tipo: 'ip-restrito', ate, nova: true }
    }

    const ate = agora + this.limites.pausaMs
    this.pausas.set(e.pessoa, { ate, id: this.novoId(), clinicaId: clinicaDaChave(e.pessoa) })
    this.podar(this.pausas, agora)
    return { tipo: 'pausada', ate, nova: true, regra: acimaDasExclusoes ? 'exclusoes' : 'escritas' }
  }

  /** Registra a marca e devolve quantas há na janela, contando esta. */
  private marcar(mapa: Map<string, number[]>, chave: string, agora: number, janela: number): number {
    const corte = agora - janela
    const vivas = (mapa.get(chave) ?? []).filter((t) => t > corte)
    vivas.push(agora)
    mapa.set(chave, vivas)
    if (mapa.size > MAX_CHAVES) {
      for (const [k, marcas] of mapa) if (marcas.every((t) => t <= corte)) mapa.delete(k)
    }
    return vivas.length
  }

  private podar(mapa: Map<string, Valendo>, agora: number): void {
    if (mapa.size <= MAX_CHAVES) return
    for (const [k, v] of mapa) if (v.ate <= agora) mapa.delete(k)
  }
}

/**
 * O IP no log, mascarado (regra 21): o bastante para ver que é o MESMO
 * endereço entre linhas, não o bastante para identificar a conexão.
 */
export function ipMascarado(ip: string): string {
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(ip)
  if (v4 !== null) return `${v4[1]!}.${v4[2]!}.x.x`
  if (ip.includes(':')) return `${ip.split(':').slice(0, 2).join(':')}:…`
  return '?'
}
