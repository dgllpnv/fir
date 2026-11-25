import { LimitePorOrigem } from '../../autenticacao/limite-por-origem'

/**
 * O RITMO DAS RODADAS DE UMA CONTA DO MEDX (spec `medx-o-que-e-desta-clinica`
 * R9 "Limite por conta"; appsec SG R-1).
 *
 * Com N clínicas na mesma conta, o cooldown por clínica vale N vezes contra o
 * MESMO usuário do MedX, e o 429 (ou o bloqueio) cai na conta inteira do
 * titular. Duas peças, as duas por `conta_do_medx_id`:
 *
 *  - **escalonar:** duas rodadas da mesma conta nunca começam com menos de
 *    `espacoMs` entre elas. A segunda ESPERA o resto (o worker roda uma
 *    rodada por vez, então esperar é escalonar, não recusar);
 *  - **limitar:** acima de `porMinuto` ou `porHora` rodadas da conta, a
 *    rodada não fala com o MedX. Não é veredito sobre a chave: a próxima tenta.
 *
 * Em memória, como o limite dos testes (`limitesDoTestePorConta`): o worker é
 * um processo só. Com duas réplicas o limite efetivo dobra — aceitável para
 * um controle de atrito, e escrito aqui para quem for escalar.
 */
export type OpcoesDoRitmo = {
  readonly espacoMs?: number
  readonly porMinuto?: number
  readonly porHora?: number
  readonly agora?: () => number
  readonly esperar?: (ms: number) => Promise<void>
}

/**
 * 10 s entre rodadas da conta dão no máximo 6 por minuto, então o limite
 * curto só morde quem fura o escalonamento (duas réplicas). 90 por hora cabem
 * 4 clínicas a cada 15 min (16) mais o "Sincronizar agora" de cada uma.
 */
export const RITMO_PADRAO = { espacoMs: 10_000, porMinuto: 6, porHora: 90 } as const

export class RitmoDaContaDoMedx {
  private readonly ultimaVez = new Map<string, number>()
  private readonly curto: LimitePorOrigem
  private readonly longo: LimitePorOrigem
  private readonly espacoMs: number
  private readonly agora: () => number
  private readonly esperar: (ms: number) => Promise<void>

  constructor(opcoes: OpcoesDoRitmo = {}) {
    this.espacoMs = opcoes.espacoMs ?? RITMO_PADRAO.espacoMs
    this.curto = new LimitePorOrigem(opcoes.porMinuto ?? RITMO_PADRAO.porMinuto, 60_000)
    this.longo = new LimitePorOrigem(opcoes.porHora ?? RITMO_PADRAO.porHora, 3_600_000)
    this.agora = opcoes.agora ?? Date.now
    this.esperar = opcoes.esperar ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
  }

  /**
   * A vez da conta: espera o escalonamento e diz se a rodada pode falar com
   * o MedX. `false` é o limite; quem chama não abre a chave.
   */
  async vez(contaDoMedxId: string): Promise<boolean> {
    const k = `conta:${contaDoMedxId}`
    const antes = this.ultimaVez.get(k)
    if (antes !== undefined) {
      const falta = antes + this.espacoMs - this.agora()
      if (falta > 0) await this.esperar(falta)
    }
    const agora = this.agora()
    // Os dois registram sempre: a rajada que insiste continua contida.
    const dentro = [this.curto.registrar(k, agora), this.longo.registrar(k, agora)].every(Boolean)
    if (dentro) this.ultimaVez.set(k, agora)
    return dentro
  }
}
