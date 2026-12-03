import { z } from 'zod'
import { idDoMedx, nomeSeguro, relogioDoMedx } from './borda-do-medx'
import { ErroDoMedx } from './erros'
import type { Pedido, Transporte } from './transporte'

/**
 * O LEITOR DO MEDX — seam declarado da integração (spec `integracao-medx.md` E).
 *
 * **Só lê** (D5, gate S-19): expõe a troca de token (`POST /token`) e leituras
 * `GET`, e nada mais. Uma escrita no MedX nasce de spec própria, nunca de um commit.
 *
 * O que ele garante a quem o usa:
 *  - **sessão em memória**, chaveada por `(clínica, impressão da chave)`: duas
 *    clínicas nunca usam o JWT uma da outra, e trocar a chave troca o JWT
 *    (S-12). Nunca em Redis nem no banco;
 *  - **leitura paginada tudo-ou-nada** (S-11): cada página passa por Zod; uma
 *    página ruim, um cursor repetido ou páginas demais abortam a leitura
 *    inteira — quem concilia nunca recebe lista parcial;
 *  - **só os campos declarados atravessam** (LGPD B2): os esquemas descartam o resto.
 */

const MARGEM_DO_TOKEN_MS = 60_000
export const MAXIMO_DE_PAGINAS = 50

const Token = z.object({
  accessToken: z.string().min(1).max(8192),
  expiresInSeconds: z.number().int().positive().max(86_400),
  scope: z.string().max(4000).nullable().optional(),
})

export const Pagina = z.object({
  hasMore: z.boolean(),
  nextCursor: z.string().max(4096).nullable().optional(),
})

const UsuarioAtual = z.object({
  id: z.number().int(),
  nome: z.string().max(400).nullable().optional(),
})

// A LISTA BRANCA do catálogo (spec `medx-o-que-e-desta-clinica` R9, SG-5):
// da unidade, id, nome, município, UF, razão social e o documento — este só
// para a impressão (R1), dentro deste arquivo, e nunca devolvido. Do setor,
// id e nome. O resto (`cnes`, endereço, `cep`, `smsDdd`, `smsTelefone`) o
// Zod descarta (`strip`) antes de qualquer código ver.
const texto = z.string().max(400).nullable().optional()
const Unidades = z.object({
  unidades: z.array(
    z.object({
      id: z.number().int(),
      nome: texto,
      municipio: texto,
      uf: texto,
      razaoSocial: texto,
      documento: z.string().max(40).nullable().optional(),
    }),
  ),
  page: Pagina,
})
// `/agenda/setores` devolve o envelope paginado comum do OpenAPI
// (`AgendaSetorResponsePageResponse`): a lista vem em `items`, com `page`
// e `meta` — o mesmo dos agendamentos e dos lançamentos, e NÃO o do catálogo
// de finanças, que nomeia a lista pela categoria (`unidades`). Supor
// `setores` aqui quebrou o teste de conexão de toda chave real. O OpenAPI
// marca `items` como anulável: nulo é lista vazia. `page` não é obrigatório
// no OpenAPI: sem ele, é uma página só.
const Setores = z.object({
  items: z
    .array(z.object({ id: z.number().int(), nome: texto }))
    .nullable()
    .transform((xs) => xs ?? []),
  page: Pagina.default({ hasMore: false }),
})

/** Teto de itens por catálogo (R9). Acima dele, nada é gravado. */
export const MAXIMO_DO_CATALOGO = 500
/** Teto de páginas por catálogo: 500 itens com `Limit=100` são 5 páginas. */
export const MAXIMO_DE_PAGINAS_DO_CATALOGO = 20

/** Uma unidade do MedX como sai daqui: com a impressão, nunca com o documento. */
export type UnidadeDoCatalogo = {
  readonly id: string
  readonly nome: string
  readonly municipio: string | null
  readonly uf: string | null
  readonly razaoSocial: string | null
  readonly impressao: string
}
export type SetorDoCatalogo = { readonly id: string; readonly nome: string }

// Para CONTAR: os itens não são lidos, só contados (minimização, B.0).
const PaginaParaContar = z.object({ items: z.array(z.unknown()).max(1000).nullable().optional(), page: Pagina })

const idSeguro = (n: number): string => {
  const id = idDoMedx(n)
  if (id === null) throw new ErroDoMedx('contrato')
  return id
}
const ou = (t: string | null | undefined, teto: number): string | null => {
  const limpo = nomeSeguro(t).slice(0, teto).trim()
  return limpo === '' ? null : limpo
}

export type Sessao = {
  readonly jwt: string
  readonly escopos: readonly string[]
  readonly expiraEm: number
}

/** O que a integração pode pedir, e só isso (LGPD B5). */
const ESCOPOS_BASE = ['agenda:read', 'contatos:details:read', 'financas:read'] as const
const ESCOPOS_DE_FATURAMENTO = ['lancamentos:read', 'faturas:read'] as const

/**
 * Compara os escopos da chave com a lista branca. `financas:read` entra na
 * base porque é ele que lista as UNIDADES — e é só catálogo, sem paciente.
 * O que FALTA impede ligar; o que SOBRA (escrita, prontuário) não impede mais:
 * a integração só lê, e isso é garantido no código e testado (ADR
 * `2026-11-17-chave-do-medx-como-a-clinica-tem`). `sobram` vai para o log.
 */
export function avaliarEscopos(
  escopos: readonly string[],
  opcoes: { faturamento: boolean },
): { faltam: string[]; sobram: string[] } {
  const tem = new Set(escopos)
  const faltam: string[] = ESCOPOS_BASE.filter((e) => !tem.has(e))
  if (opcoes.faturamento && !ESCOPOS_DE_FATURAMENTO.some((e) => tem.has(e))) {
    faltam.push('lancamentos:read ou faturas:read')
  }
  const permitidos = new Set<string>([...ESCOPOS_BASE, ...(opcoes.faturamento ? ESCOPOS_DE_FATURAMENTO : [])])
  const sobram = [...tem].filter((e) => !permitidos.has(e)).sort()
  return { faltam, sobram }
}

/**
 * O RITMO DAS CHAMADAS ao MedX (o 429 que derrubava a rodada, 02/12/2026).
 *
 * Medido com as chaves reais: perto de 30 chamadas seguidas, o MedX responde
 * 429. Antes, o 429 derrubava a rodada inteira; a seguinte refazia as mesmas
 * chamadas e caía de novo, para sempre (uma agenda de 825 consultas nunca
 * virava cartão). Agora, duas peças, no único ponto que fala com o fio:
 *
 *  - **intervalo:** duas chamadas deste leitor nunca saem com menos de
 *    `intervaloMs` entre elas. O worker é um processo só e roda uma rodada por
 *    vez, então o intervalo vale para a conta inteira;
 *  - **esperar e tentar de novo:** no 429, espera o `Retry-After` do MedX (ou
 *    `esperaPadraoMs`), nunca mais que `esperaMaximaMs`, e tenta de novo, até
 *    `tentativas` vezes. Depois disso, o `limite` sobe a quem chamou — e a
 *    agenda decide o que dá para gravar com o que já leu.
 *
 * O padrão é SEM ritmo (os testes não esperam); o worker passa `RITMO_DO_MEDX`.
 */
export type RitmoDasChamadas = {
  readonly intervaloMs: number
  readonly tentativas: number
  readonly esperaPadraoMs: number
  readonly esperaMaximaMs: number
  readonly esperar?: (ms: number) => Promise<void>
}

export const RITMO_DO_MEDX: RitmoDasChamadas = {
  intervaloMs: 1_000,
  tentativas: 3,
  esperaPadraoMs: 20_000,
  esperaMaximaMs: 60_000,
}

const SEM_RITMO: RitmoDasChamadas = { intervaloMs: 0, tentativas: 0, esperaPadraoMs: 0, esperaMaximaMs: 0 }

export class LeitorDoMedx {
  private readonly sessoes = new Map<string, Sessao>()
  private ultimaChamada = Number.NEGATIVE_INFINITY
  private readonly esperar: (ms: number) => Promise<void>

  constructor(
    private readonly transporte: Transporte,
    private readonly agora: () => number = Date.now,
    private readonly ritmo: RitmoDasChamadas = SEM_RITMO,
  ) {
    this.esperar = ritmo.esperar ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
  }

  /** Toda chamada passa aqui: o intervalo antes, e o 429 esperado e tentado de novo. */
  private async chamar(p: Pedido): Promise<string> {
    for (let tentativa = 0; ; tentativa++) {
      const falta = this.ultimaChamada + this.ritmo.intervaloMs - this.agora()
      if (falta > 0) await this.esperar(falta)
      this.ultimaChamada = this.agora()
      try {
        return await this.transporte(p)
      } catch (e) {
        if (!(e instanceof ErroDoMedx) || e.codigo !== 'limite' || tentativa >= this.ritmo.tentativas) throw e
        const ms = Math.min(e.esperarMs ?? this.ritmo.esperaPadraoMs, this.ritmo.esperaMaximaMs)
        console.warn(`[integracoes] o MedX pediu para esperar; nova tentativa em ${Math.round(ms / 1000)} s`)
        await this.esperar(ms)
      }
    }
  }

  /** A chave aberta entra aqui e não é guardada: só o JWT, em memória, até expirar. */
  async sessao(clinicaId: string, impressao: string, chave: string): Promise<Sessao> {
    const k = `${clinicaId}:${impressao}`
    const atual = this.sessoes.get(k)
    if (atual !== undefined && atual.expiraEm - MARGEM_DO_TOKEN_MS > this.agora()) return atual
    // Uma clínica com chave nova deixa a sessão da antiga para trás: esquecer agora.
    for (const chaveDoMapa of this.sessoes.keys()) if (chaveDoMapa.startsWith(`${clinicaId}:`)) this.sessoes.delete(chaveDoMapa)

    const t = this.ler(Token, await this.chamar({ metodo: 'POST', caminho: '/token', corpo: { integrationToken: chave } }))
    const s: Sessao = {
      jwt: t.accessToken,
      escopos: (t.scope ?? '').split(/\s+/).filter((x) => x !== ''),
      expiraEm: this.agora() + t.expiresInSeconds * 1000,
    }
    this.sessoes.set(k, s)
    return s
  }

  /** Esquece a sessão da clínica (chave trocada, removida ou recusada). */
  esquecer(clinicaId: string): void {
    for (const k of this.sessoes.keys()) if (k.startsWith(`${clinicaId}:`)) this.sessoes.delete(k)
  }

  async usuarioAtual(s: Sessao): Promise<{ id: string; nome: string }> {
    const u = this.ler(UsuarioAtual, await this.get(s, '/agenda/usuario-atual'))
    return { id: String(u.id), nome: (u.nome ?? '').slice(0, 200) }
  }

  /**
   * O catálogo das unidades que o usuário alcança (R1, R9), sem repetição de
   * id, e de quantas EMPRESAS elas são (só a contagem, para o log). O
   * documento entra em `impressaoDe` e em nenhum outro lugar: o que sai daqui
   * tem a impressão, nunca o documento. Nomes por `nomeSeguro` (S-15). Mais
   * de 500 itens, ou páginas demais, abortam: nada parcial.
   */
  async catalogoDeUnidades(
    s: Sessao,
    impressaoDe: (unidadeId: string, documento: string | null) => string,
  ): Promise<{ unidades: UnidadeDoCatalogo[]; empresas: number }> {
    const porId = new Map<string, UnidadeDoCatalogo>()
    const documentos = new Set<string>()
    let lidos = 0
    await this.paginar(
      s,
      '/financas/unidades',
      { Limit: '100' },
      Unidades,
      (p) => {
        lidos += p.unidades.length
        if (lidos > MAXIMO_DO_CATALOGO) throw new ErroDoMedx('catalogo_grande')
        for (const u of p.unidades) {
          const id = idSeguro(u.id)
          const digitos = (u.documento ?? '').replace(/\D/g, '')
          if (digitos !== '') documentos.add(digitos)
          if (porId.has(id)) continue
          const uf = nomeSeguro(u.uf).toUpperCase()
          porId.set(id, {
            id,
            nome: ou(u.nome, 200) ?? `Unidade ${id}`,
            municipio: ou(u.municipio, 100),
            uf: /^[A-Z]{2}$/.test(uf) ? uf : null,
            razaoSocial: ou(u.razaoSocial, 200),
            impressao: impressaoDe(id, u.documento ?? null),
          })
        }
      },
      { maximoDePaginas: MAXIMO_DE_PAGINAS_DO_CATALOGO },
    )
    return { unidades: [...porId.values()], empresas: documentos.size }
  }

  /** O catálogo dos setores da agenda (R9): id e nome, com os mesmos tetos. */
  async catalogoDeSetores(s: Sessao): Promise<SetorDoCatalogo[]> {
    const porId = new Map<string, SetorDoCatalogo>()
    let lidos = 0
    await this.paginar(
      s,
      '/agenda/setores',
      { Limit: '100' },
      Setores,
      (p) => {
        lidos += p.items.length
        if (lidos > MAXIMO_DO_CATALOGO) throw new ErroDoMedx('catalogo_grande')
        for (const x of p.items) {
          const id = idSeguro(x.id)
          if (!porId.has(id)) porId.set(id, { id, nome: ou(x.nome, 200) ?? `Setor ${id}` })
        }
      },
      { maximoDePaginas: MAXIMO_DE_PAGINAS_DO_CATALOGO },
    )
    return [...porId.values()]
  }

  /**
   * QUANTAS consultas o setor tem em `[de, ate)`, até `teto` (ADR
   * `2026-12-03-contar-consultas-por-setor-no-teste`). Só o número sai daqui:
   * cada item é aceito como `unknown` e descartado na contagem, sem ler campo
   * nenhum — paciente, horário e status nunca são interpretados nem guardados.
   * Para de pedir páginas ao chegar no teto.
   */
  async contarConsultas(s: Sessao, setorId: string, de: Date, ate: Date, teto: number): Promise<number> {
    const query = { Inicio: relogioDoMedx(de), Fim: relogioDoMedx(ate), SetorId: setorId, Limit: '100' }
    const vistos = new Set<string>()
    let cursor: string | undefined
    let n = 0
    for (let pagina = 0; pagina < Math.max(1, Math.ceil(teto / 100)); pagina++) {
      const p = this.ler(
        PaginaParaContar,
        await this.get(s, '/agenda/agendamentos/detalhes', cursor === undefined ? query : { ...query, Cursor: cursor }),
      )
      n += p.items?.length ?? 0
      if (n >= teto || !p.page.hasMore) break
      const proximo = p.page.nextCursor
      if (proximo === null || proximo === undefined || proximo === '' || vistos.has(proximo)) throw new ErroDoMedx('contrato')
      vistos.add(proximo)
      cursor = proximo
    }
    return Math.min(n, teto)
  }

  /** Um recurso só (`GET`), validado. 404 lança `ErroDoMedx('nao_encontrado')`. */
  async obter<T>(s: Sessao, caminho: string, esquema: z.ZodType<T>): Promise<T> {
    return this.ler(esquema, await this.get(s, caminho))
  }

  /**
   * Lê todas as páginas, validando cada uma, e só então entrega — por
   * `aoLer`, página a página, a quem acumula. Uma falha em qualquer página
   * lança: quem acumulou descarta tudo (tudo-ou-nada, S-11).
   */
  async paginar<T extends { page: z.infer<typeof Pagina> }>(
    s: Sessao,
    caminho: string,
    query: Readonly<Record<string, string>>,
    esquema: z.ZodType<T, z.ZodTypeDef, unknown>,
    aoLer: (pagina: T) => void,
    opcoes: { decimais?: readonly string[]; maximoDePaginas?: number } = {},
  ): Promise<void> {
    const decimais = new Set(opcoes.decimais ?? [])
    const vistos = new Set<string>()
    let cursor: string | undefined
    const maximo = Math.min(opcoes.maximoDePaginas ?? MAXIMO_DE_PAGINAS, MAXIMO_DE_PAGINAS)
    for (let n = 0; n < maximo; n++) {
      const pagina = this.ler(
        esquema,
        await this.get(s, caminho, cursor === undefined ? query : { ...query, Cursor: cursor }),
        decimais,
      )
      aoLer(pagina)
      if (!pagina.page.hasMore) return
      const proximo = pagina.page.nextCursor
      if (proximo === null || proximo === undefined || proximo === '' || vistos.has(proximo)) {
        throw new ErroDoMedx('contrato')
      }
      vistos.add(proximo)
      cursor = proximo
    }
    throw new ErroDoMedx('contrato')
  }

  private get(s: Sessao, caminho: string, query?: Readonly<Record<string, string>>): Promise<string> {
    const p: Pedido = { metodo: 'GET', caminho, bearer: s.jwt, ...(query === undefined ? {} : { query }) }
    return this.chamar(p)
  }

  /**
   * `decimais`: os campos de DINHEIRO. Chegam como o texto do JSON
   * (`context.source` do reviver, Node ≥ 21), nunca como `number`: o float de
   * `JSON.parse` lê `1.005` como 1,00 e o parecer de números (N-B4) proíbe que
   * ele seja usado. Quem lê o texto é `Dinheiro.deDecimalExterno`.
   */
  private ler<T>(esquema: z.ZodType<T, z.ZodTypeDef, unknown>, texto: string, decimais: ReadonlySet<string> = new Set()): T {
    let bruto: unknown
    try {
      bruto =
        decimais.size === 0
          ? JSON.parse(texto)
          : JSON.parse(texto, ((chave: string, valor: unknown, contexto?: { source?: string }) =>
              typeof valor === 'number' && decimais.has(chave) && contexto?.source !== undefined
                ? contexto.source
                : valor) as Parameters<typeof JSON.parse>[1])
    } catch {
      throw new ErroDoMedx('contrato')
    }
    const r = esquema.safeParse(bruto)
    if (!r.success) throw new ErroDoMedx('contrato')
    return r.data
  }
}
