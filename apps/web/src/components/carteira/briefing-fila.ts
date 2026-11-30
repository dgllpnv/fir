import type { SalvarBriefingEntrada } from '@fir/contracts'

/**
 * **A FILA DE SALVAMENTO DO BRIEFING — nunca perder resposta digitada.**
 *
 * A tela guarda o que a pessoa digita no próprio estado (otimista) e entrega
 * cada alteração a esta fila. A fila:
 *
 *  - junta as alterações por pergunta (a mais nova vence) e manda **só o que
 *    mudou**, depois de uma pausa na digitação (`espera`) ou na hora, quando a
 *    tela pede (`salvarAgora`: troca de opção, saída do campo, "Pausar");
 *  - manda **um pedido por vez**: o que muda durante um envio espera o envio
 *    terminar, para o servidor nunca receber a resposta velha depois da nova;
 *  - quando o envio falha, **devolve o lote à fila** (sem passar por cima do
 *    que foi digitado depois) e tenta de novo sozinha, com intervalo
 *    crescente, se a falha for de rede ou do servidor;
 *  - quando o servidor responde que o briefing foi concluído, **para e guarda**
 *    o que falta: a tela pede para reabrir e chama `desbloquear`.
 *
 * Nada aqui toca rede nem armazenamento: quem envia é a função `enviar` que a
 * tela entrega. Por isso a fila é testável sem navegador
 * (`briefing-fila.test.ts`). As respostas só existem na memória da página.
 */

export type Alteracoes = SalvarBriefingEntrada

export type EstadoDoSalvamento =
  | { readonly tag: 'parado' }
  | { readonly tag: 'pendente' }
  | { readonly tag: 'salvando' }
  | { readonly tag: 'salvo'; readonly em: Date }
  /** `repetindo`: a fila vai tentar de novo sozinha. Sem isso, só pelo botão. */
  | { readonly tag: 'erro'; readonly repetindo: boolean }
  /** O servidor recusou porque o briefing está concluído. O que falta continua guardado. */
  | { readonly tag: 'concluido' }

export type DestinoDoErro = 'repetir' | 'parar' | 'concluido'

export type FilaDeSalvamento = {
  readonly registrar: (alteracoes: Alteracoes) => void
  /** Manda tudo o que falta agora. `true` se, ao fim, nada ficou por salvar. */
  readonly salvarAgora: (aoSair?: boolean) => Promise<boolean>
  readonly temNaoSalvo: () => boolean
  readonly estado: () => EstadoDoSalvamento
  readonly assinar: (ouvinte: (e: EstadoDoSalvamento) => void) => () => void
  readonly desbloquear: () => void
}

export const ESPERA_DA_DIGITACAO_MS = 800
const MAXIMO_POR_PEDIDO = 200
const RECUO_INICIAL_MS = 2000
const RECUO_MAXIMO_MS = 30000

type Lote = {
  programa?: Alteracoes['programa']
  respostas: NonNullable<Alteracoes['respostas']>
  situacoes: NonNullable<Alteracoes['situacoes']>
  quem: NonNullable<Alteracoes['quem']>
}

const loteVazio = (): Lote => ({ respostas: {}, situacoes: {}, quem: {} })

const tamanho = (l: Lote): number =>
  Object.keys(l.respostas).length + Object.keys(l.situacoes).length + Object.keys(l.quem).length

const vazio = (l: Lote): boolean => l.programa === undefined && tamanho(l) === 0

/** Junta `novo` sobre `base`: na mesma pergunta, vence `novo`. */
function juntar(base: Lote, novo: Alteracoes): Lote {
  return {
    ...(novo.programa !== undefined
      ? { programa: novo.programa }
      : base.programa !== undefined
        ? { programa: base.programa }
        : {}),
    respostas: { ...base.respostas, ...(novo.respostas ?? {}) },
    situacoes: { ...base.situacoes, ...(novo.situacoes ?? {}) },
    quem: { ...base.quem, ...(novo.quem ?? {}) },
  }
}

/** Só as chaves que têm conteúdo: o servidor recebe o que mudou e mais nada. */
function emCorpo(l: Lote): Alteracoes {
  return {
    ...(l.programa !== undefined ? { programa: l.programa } : {}),
    ...(Object.keys(l.respostas).length > 0 ? { respostas: l.respostas } : {}),
    ...(Object.keys(l.situacoes).length > 0 ? { situacoes: l.situacoes } : {}),
    ...(Object.keys(l.quem).length > 0 ? { quem: l.quem } : {}),
  }
}

export function criarFilaDeSalvamento(opcoes: {
  /** `aoSair`: a página está saindo de vista; quem envia pode pedir `keepalive`. */
  readonly enviar: (corpo: Alteracoes, aoSair: boolean) => Promise<unknown>
  readonly classificar: (erro: unknown) => DestinoDoErro
  readonly espera?: number
  readonly maximoPorPedido?: number
  readonly agora?: () => Date
}): FilaDeSalvamento {
  const espera = opcoes.espera ?? ESPERA_DA_DIGITACAO_MS
  const maximo = opcoes.maximoPorPedido ?? MAXIMO_POR_PEDIDO
  const agora = opcoes.agora ?? (() => new Date())

  let pendente = loteVazio()
  let emVoo: Promise<boolean> | null = null
  let relogio: ReturnType<typeof setTimeout> | null = null
  let falha: { repetindo: boolean } | null = null
  let tentativas = 0
  let bloqueada = false
  let salvoEm: Date | null = null
  const ouvintes = new Set<(e: EstadoDoSalvamento) => void>()

  const estado = (): EstadoDoSalvamento => {
    if (bloqueada) return { tag: 'concluido' }
    if (emVoo !== null) return { tag: 'salvando' }
    if (falha !== null) return { tag: 'erro', repetindo: falha.repetindo }
    if (!vazio(pendente)) return { tag: 'pendente' }
    if (salvoEm !== null) return { tag: 'salvo', em: salvoEm }
    return { tag: 'parado' }
  }

  const avisar = () => {
    const e = estado()
    for (const o of ouvintes) o(e)
  }

  const pararRelogio = () => {
    if (relogio !== null) clearTimeout(relogio)
    relogio = null
  }

  const marcar = (ms: number) => {
    pararRelogio()
    relogio = setTimeout(() => {
      relogio = null
      void esvaziar(false)
    }, ms)
  }

  /** Tira da fila o que cabe num pedido; o resto fica para o seguinte. */
  function tirarLote(): Lote {
    if (tamanho(pendente) <= maximo) {
      const tudo = pendente
      pendente = loteVazio()
      return tudo
    }
    const lote = loteVazio()
    const resto = loteVazio()
    if (pendente.programa !== undefined) lote.programa = pendente.programa
    let n = 0
    for (const parte of ['respostas', 'situacoes', 'quem'] as const) {
      for (const [id, valor] of Object.entries(pendente[parte])) {
        const destino = n < maximo ? lote : resto
        ;(destino[parte] as Record<string, unknown>)[id] = valor
        n++
      }
    }
    pendente = resto
    return lote
  }

  function despachar(aoSair: boolean): Promise<boolean> {
    const lote = tirarLote()
    falha = null
    const envio = (async (): Promise<boolean> => {
      try {
        await opcoes.enviar(emCorpo(lote), aoSair)
        emVoo = null
        tentativas = 0
        salvoEm = agora()
        avisar()
        return true
      } catch (erro) {
        // O lote volta POR BAIXO do que entrou durante o envio: o mais novo vence.
        pendente = juntar(lote, pendente)
        emVoo = null
        const destino = opcoes.classificar(erro)
        if (destino === 'concluido') {
          bloqueada = true
        } else {
          falha = { repetindo: destino === 'repetir' }
          if (destino === 'repetir') {
            tentativas++
            marcar(Math.min(RECUO_MAXIMO_MS, RECUO_INICIAL_MS * 2 ** (tentativas - 1)))
          }
        }
        avisar()
        return false
      }
    })()
    emVoo = envio
    avisar()
    return envio
  }

  async function esvaziar(aoSair: boolean): Promise<boolean> {
    pararRelogio()
    for (;;) {
      if (emVoo !== null) {
        if (!(await emVoo)) return false
        continue
      }
      if (vazio(pendente)) return true
      if (bloqueada) return false
      if (!(await despachar(aoSair))) return false
    }
  }

  return {
    registrar(alteracoes) {
      pendente = juntar(pendente, alteracoes)
      if (vazio(pendente)) return
      if (!bloqueada) {
        // Digitar depois de uma falha recomeça a contagem: a próxima tentativa é logo.
        falha = null
        tentativas = 0
        marcar(espera)
      }
      avisar()
    },
    salvarAgora: (aoSair = false) => esvaziar(aoSair),
    temNaoSalvo: () => emVoo !== null || !vazio(pendente),
    estado,
    assinar(ouvinte) {
      ouvintes.add(ouvinte)
      return () => {
        ouvintes.delete(ouvinte)
      }
    },
    desbloquear() {
      if (!bloqueada) return
      bloqueada = false
      avisar()
      if (!vazio(pendente)) void esvaziar(false)
    },
  }
}
