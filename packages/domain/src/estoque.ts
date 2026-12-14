import { Quantidade } from './quantidade'
import { erro, erroDe, ok, type Result } from './resultado'

/**
 * O ESTOQUE, na aritmética — puro, sem I/O, sem framework.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * AS TRÊS UNIDADES, E POR QUE ELAS MORAM NO CADASTRO
 *
 *   1 unidCompra = fatorCompra × medida      (1 caixa  = 4 ampolas)
 *   1 medida     = fatorUso    × unidUso     (1 ampola = 5 mg)
 *
 * **`medida` é a unidade de estoque: a da contagem e a da tela.** O saldo é
 * GUARDADO na menor unidade declarada (`unidadeDoSaldo`, ADR 2026-12-13), e a
 * tela o mostra em `medida`. A entrada pode ser lançada em caixas, a contagem
 * em ampolas e a dose em mg, e os três entram por uma porta só, `paraSaldo`.
 *
 * Nenhum número de conversão aparece neste arquivo (regra 9). O único inteiro
 * declarado aqui é `MEDIDA_INTEIRA`, que não é fator de item nenhum: é a
 * definição de "uma unidade da medida, em milésimos", a mesma constante que
 * `Quantidade` usa para formatar.
 * ────────────────────────────────────────────────────────────────────────────
 */

/**
 * Uma unidade de `medida`, em milésimos.
 *
 * `Quantidade` guarda milésimos da unidade declarada; então uma ampola inteira
 * é `1000n`, e meia ampola é `500n`. É esta constante — e não um fator de item
 * — que define onde o frasco "acaba", e por isso a sobra arredonda para o
 * próximo múltiplo dela.
 */
export const MEDIDA_INTEIRA = 1_000n

/**
 * O cadastro de unidades de um item, como ele sai do banco.
 *
 * As duas conversões viajam em PARES, e o tipo as amarra: `unidCompra` sem
 * `fatorCompra` seria uma conversão meio declarada, e a migration diz a mesma
 * coisa com um `CHECK`. Quem cadastrou "caixa" sem dizer quantas ampolas vêm
 * nela não cadastrou conversão nenhuma.
 */
export type ItemComUnidades = {
  /** A unidade de estoque: a da contagem e a da tela. O saldo é guardado em `unidadeDoSaldo`. */
  readonly medida: string
  readonly unidCompra: string | null
  /** 1 unidCompra = fatorCompra × medida, em milésimos. */
  readonly fatorCompra: bigint | null
  readonly unidUso: string | null
  /** 1 medida = fatorUso × unidUso, em milésimos. */
  readonly fatorUso: bigint | null
  /**
   * `false` = a sobra do frasco aberto **não** é usada no próximo paciente, e
   * a baixa gera um descarte junto (regra 15).
   */
  readonly aproveitaSobra: boolean
}

const unidadeNaoDeclarada = (q: Quantidade, i: ItemComUnidades) =>
  erro(
    erroDe(
      'UnidadeNaoDeclarada',
      `"${q.unidade}" não é uma unidade declarada deste item. ` +
        `Ele conta em ${i.medida}` +
        `${i.unidCompra === null ? '' : `, compra em ${i.unidCompra}`}` +
        `${i.unidUso === null ? '' : `, aplica em ${i.unidUso}`}. ` +
        `Confira as unidades de medida no cadastro do item.`,
    ),
  )

/**
 * **A UNIDADE DO SALDO: a menor que o item declara** (ADR 2026-12-13).
 *
 * É a de uso quando há uma, e a de estoque quando não há. Todo valor gravado
 * do item (movimento, contagem em andamento, diferença reconhecida) está em
 * milésimos dela.
 *
 * Por que não `medida`: num frasco de 60 mg, a dose de 2,5 mg é 1/24 de
 * frasco, e nenhum número de casas decimais representa isso exatamente. Na
 * menor unidade a dose é sempre exata, e o frasco é que vira múltiplo dela
 * (60 mg = 60.000 milésimos), o que nunca perde nada.
 */
export const unidadeDoSaldo = (i: ItemComUnidades): string =>
  i.unidUso !== null && i.fatorUso !== null ? i.unidUso : i.medida

/**
 * Quantos milésimos da unidade do saldo cabem em UMA `medida`.
 *
 * Sem unidade de uso, é `MEDIDA_INTEIRA` (o saldo já é a medida). Com ela, é o
 * `fatorUso` do cadastro (1 frasco = 60 mg → 60.000). É o divisor de toda
 * exibição em `medida`, do custo por medida e da sobra (regra 15).
 */
export const milesimosPorMedida = (i: ItemComUnidades): bigint =>
  i.unidUso !== null && i.fatorUso !== null ? i.fatorUso : MEDIDA_INTEIRA

/**
 * Converte qualquer quantidade **declarada no cadastro** para a UNIDADE DO
 * SALDO, exatamente.
 *
 * É a única porta pela qual quantidade entra no estoque: da nota (caixas), da
 * contagem (medida) ou da dose (uso). Toda conversão aqui é multiplicação pelos
 * fatores do cadastro, e a que não fechar inteira é erro. Unidade que o item
 * não declarou é **erro**, nunca uma conversão em silêncio (regra 10): o
 * silêncio aqui é a dose mil vezes maior aplicada em alguém.
 */
export function paraSaldo(q: Quantidade, i: ItemComUnidades): Result<Quantidade> {
  const destino = unidadeDoSaldo(i)
  if (q.unidade === destino) return ok(q)
  const porMedida = milesimosPorMedida(i)
  if (q.unidade === i.medida) return multiplicar(q, porMedida, MEDIDA_INTEIRA, destino)
  if (i.unidCompra !== null && i.fatorCompra !== null && q.unidade === i.unidCompra) {
    return multiplicar(q, i.fatorCompra * porMedida, MEDIDA_INTEIRA * MEDIDA_INTEIRA, destino)
  }
  return unidadeNaoDeclarada(q, i)
}

function multiplicar(q: Quantidade, num: bigint, den: bigint, destino: string): Result<Quantidade> {
  if (num <= 0n) return erro(erroDe('FatorInvalido', 'O fator de conversão do item é zero.'))
  const produto = q.milesimos * num
  if (produto % den !== 0n) {
    return erro(
      erroDe(
        'ConversaoInexata',
        `Converter ${q.formatar()} para ${destino} não dá um valor exato. ` +
          `Confira os fatores de conversão do item.`,
      ),
    )
  }
  return ok(Quantidade.deMilesimos(produto / den, destino))
}

/**
 * Da unidade do saldo para `medida`, **só para exibir**: arredonda no milésimo
 * da medida, meio para longe do zero ("57,5 mg" → "0,958 Frasco").
 *
 * Nenhuma escrita e nenhuma soma passam por aqui. Some e subtraia na unidade
 * do saldo, e converta o resultado: converter cada parcela e somar acumularia
 * o arredondamento, que é o defeito que esta representação existe para evitar.
 */
export function doSaldoParaMedida(q: Quantidade, i: ItemComUnidades): Quantidade {
  const porMedida = milesimosPorMedida(i)
  if (porMedida === MEDIDA_INTEIRA && q.unidade === i.medida) return q
  return Quantidade.deMilesimos(dividirMeioParaLonge(q.milesimos * MEDIDA_INTEIRA, porMedida), i.medida)
}

/**
 * O saldo em outra unidade do cadastro, **só para exibir**: a tela mostra
 * "0,958 Frasco · 57,5 mg", que é a frase do MANUAL.
 *
 * `uso` é o próprio saldo quando o item tem unidade de uso. `compra` arredonda
 * no milésimo, como `doSaldoParaMedida`.
 */
export function doSaldoParaExibicao(
  q: Quantidade,
  i: ItemComUnidades,
  destino: 'uso' | 'compra',
): Result<Quantidade> {
  if (destino === 'uso') {
    if (i.unidUso === null || i.fatorUso === null) {
      return erro(erroDe('UnidadeNaoDeclarada', 'Este item não tem unidade de uso no cadastro.'))
    }
    return ok(q.unidade === i.unidUso ? q : Quantidade.deMilesimos(q.milesimos, i.unidUso))
  }
  if (i.unidCompra === null || i.fatorCompra === null) {
    return erro(erroDe('UnidadeNaoDeclarada', 'Este item não tem unidade de compra no cadastro.'))
  }
  return ok(
    Quantidade.deMilesimos(
      dividirMeioParaLonge(q.milesimos * MEDIDA_INTEIRA * MEDIDA_INTEIRA, milesimosPorMedida(i) * i.fatorCompra),
      i.unidCompra,
    ),
  )
}

/** `n / d` ao inteiro mais próximo, meio para longe do zero (`d > 0`). */
function dividirMeioParaLonge(n: bigint, d: bigint): bigint {
  const metade = d / 2n
  return n >= 0n ? (n + metade) / d : -((-n + metade) / d)
}

/**
 * A BAIXA DE UMA DOSE: o consumo, e o descarte da sobra quando ele existe.
 *
 * **Dois movimentos, nunca um arredondamento** (regra 15): abrir o frasco de
 * 5 mg para aplicar 2,5 mg tira **o frasco inteiro** da prateleira; 2,5 mg vão
 * na paciente e 2,5 mg são perda explicada. Somar os dois num movimento só
 * apagaria a distinção entre "aplicado" e "jogado fora" — que é justamente o
 * que a análise do estoque mede.
 *
 * **A sobra exige `unidUso` declarado**, e esta é a regra do protótipo
 * (`sobraDescartada = !!usoItem(it) && it.aproveitaSobra === false`). Ela está
 * certa: "sobra de frasco aberto" só existe onde há frasco de que se tira
 * dose. Num descartável, arredondar para cima descartaria meia seringa que
 * ninguém abriu.
 */
export type Baixa = {
  readonly consumo: Quantidade
  /** `null` quando a dose fecha medidas inteiras, ou o item aproveita a sobra. */
  readonly descarte: Quantidade | null
}

export function baixaDoItem(dose: Quantidade, i: ItemComUnidades): Result<Baixa> {
  const noSaldo = paraSaldo(dose, i)
  if (noSaldo.tipo === 'erro') return noSaldo

  const q = noSaldo.valor
  if (q.milesimos <= 0n) {
    return erro(erroDe('QuantidadeInvalida', 'A quantidade precisa ser maior que zero.'))
  }

  const geraSobra = i.unidUso !== null && !i.aproveitaSobra
  // O frasco "acaba" num múltiplo de UMA medida, na unidade do saldo.
  const porMedida = milesimosPorMedida(i)
  const resto = q.milesimos % porMedida
  if (!geraSobra || resto === 0n) return ok({ consumo: q, descarte: null })

  return ok({
    consumo: q,
    descarte: Quantidade.deMilesimos(porMedida - resto, q.unidade),
  })
}

/* ======================================================================
 * SALDO DERIVADO (regra 11)
 * ====================================================================== */

export const TIPOS_DE_MOVIMENTO = [
  'contagem',
  'entrada',
  'consumo',
  'descarte',
  'interno',
  'ajuste',
] as const
export type TipoDeMovimento = (typeof TIPOS_DE_MOVIMENTO)[number]

/**
 * O sinal **do tipo**, e não um campo que alguém digita.
 *
 * `0` = a contagem não soma, ela **reinicia**. `null` = `ajuste`, o único dos
 * dois sentidos, que carrega o sinal no próprio valor — é como a migration o
 * grava, e é o que faz "faltou 1" e "sobrou 1" caberem num tipo só.
 *
 * O protótipo tem uma coluna `sinal` só para o ajuste, e o resto deriva de um
 * `if` encadeado (`sinalMov`). Aqui o valor gravado já é o signed, então esta
 * função existe para VALIDAR a escrita, não para somar a leitura.
 */
export function sinalDoTipo(tipo: TipoDeMovimento): 1 | -1 | 0 | null {
  if (tipo === 'entrada') return 1
  if (tipo === 'contagem') return 0
  if (tipo === 'ajuste') return null
  return -1
}

/**
 * Um movimento, na forma mínima que o cálculo precisa.
 *
 * `milesimos` já vem **assinado e na unidade do saldo** — é assim que a migration o
 * grava, e é o que faz o saldo ser uma soma em vez de um `switch`.
 */
export type MovimentoDeEstoque = {
  readonly id: string
  readonly tipo: TipoDeMovimento
  /** Assinado, em milésimos da unidade do saldo (`unidadeDoSaldo`). */
  readonly milesimos: bigint
  /** Dia civil no fuso da clínica, `aaaa-mm-dd`. */
  readonly dia: string
  /** Instante UTC, para desempatar dois movimentos do mesmo dia. */
  readonly em: string
  /**
   * A ORDEM DE GRAVAÇÃO, monotônica por clínica — o último desempate.
   *
   * Ela não é luxo: em Postgres `now()` é o instante da TRANSAÇÃO, então toda
   * linha escrita junta compartilha `em` **exatamente**. A baixa de uma sessão
   * grava consumo e descarte na mesma transação; `salvarItemEstoque` grava o
   * item e a contagem inicial na mesma. Sem um desempate monotônico, uma
   * contagem e uma entrada do mesmo instante ordenariam de forma arbitrária, e
   * o saldo mudaria entre duas leituras do mesmo dado — a entrada contaria ou
   * não contaria conforme o humor do `sort`.
   *
   * No banco é um `bigserial`. O protótipo faz o mesmo extraindo o número do
   * id (`movSeq`), o que funciona lá porque o id dele é `em` + contador.
   */
  readonly sequencia: bigint
  /** A validade do lote (`aaaa-mm-dd`), ou `null` quando o item não controla. */
  readonly lote: string | null
  /** O movimento que esta linha reverte. Nulo em tudo que não é compensação. */
  readonly compensaId?: string | null
  /**
   * A CONTAGEM a que esta linha pertence — e é ela que torna a contagem de um
   * item com três lotes **uma** contagem, e não três.
   *
   * O protótipo guarda `validades: [{v, q}]` dentro de um movimento só. Aqui o
   * array é impossível: há uma coluna `lote` por linha (e isso é deliberado —
   * `CONTEXT.md` diz que o saldo por lote tem de corresponder a movimento
   * nenhum inventado). Então a prateleira com 2 frascos de junho e 1 de
   * setembro produz **duas linhas** de `contagem`, amarradas por `contagemId`.
   *
   * **Sem o grupo, o saldo leria só a ÚLTIMA linha** — o item com três lotes
   * contados mostraria o saldo do último, e os outros dois frascos
   * desapareceriam do estoque sem nenhum erro na tela.
   *
   * `null`/ausente = a contagem SOLTA de `movEstoque`, que é um ponto de
   * partida sozinha.
   */
  readonly contagemId?: string | null
}

/**
 * A chave do GRUPO de contagem a que um movimento pertence.
 *
 * A contagem solta é o seu próprio grupo: assim o resto do arquivo não precisa
 * distinguir os dois casos, e a contagem de `movEstoque` continua reiniciando
 * o saldo como sempre reiniciou.
 */
export const chaveDaContagem = (m: MovimentoDeEstoque): string => m.contagemId ?? m.id

/**
 * A ORDEM CANÔNICA: `(dia, em, sequencia)`.
 *
 * `dia` primeiro porque é a data de NEGÓCIO — o lançamento retroativo de uma
 * entrada de ontem conta antes da contagem de hoje, mesmo tendo sido digitado
 * depois. `sequencia` por último para que a ordem seja **total**: ver a nota em
 * `MovimentoDeEstoque.sequencia`.
 */
export const ordemDeMovimento = (a: MovimentoDeEstoque, b: MovimentoDeEstoque): number =>
  a.dia.localeCompare(b.dia) ||
  a.em.localeCompare(b.em) ||
  (a.sequencia < b.sequencia ? -1 : a.sequencia > b.sequencia ? 1 : 0)

/**
 * Os movimentos a partir da última contagem (inclusive), já ordenados.
 *
 * `contagem` é o GRUPO inteiro — todas as linhas da mesma contagem, uma por
 * lote. `depois` é o que veio depois da última delas, sem elas.
 */
function desdeAUltimaContagem(movs: readonly MovimentoDeEstoque[]): {
  readonly contagem: readonly MovimentoDeEstoque[]
  readonly depois: readonly MovimentoDeEstoque[]
} {
  const ordenados = [...movs].sort(ordemDeMovimento)
  let corte = -1
  for (const [i, m] of ordenados.entries()) if (m.tipo === 'contagem') corte = i
  if (corte === -1) return { contagem: [], depois: ordenados }

  const grupo = chaveDaContagem(ordenados[corte]!)
  const daContagem = (m: MovimentoDeEstoque) =>
    m.tipo === 'contagem' && chaveDaContagem(m) === grupo
  // O fim do grupo, e não o índice da última linha: as linhas de uma contagem
  // nascem na mesma transação e são contíguas, mas depender disso seria
  // depender de `now()` nunca empatar entre transações.
  let fim = corte
  for (const [i, m] of ordenados.entries()) if (daContagem(m) && i > fim) fim = i

  return {
    contagem: ordenados.filter(daContagem),
    depois: ordenados.slice(fim + 1).filter((m) => !daContagem(m)),
  }
}

const somaDe = (movs: readonly MovimentoDeEstoque[]): bigint =>
  movs.reduce((s, m) => s + m.milesimos, 0n)

export type SaldoDoItem = {
  readonly saldo: Quantidade
  /**
   * Nunca houve contagem neste item.
   *
   * A tela usa isto para o aviso "itens sem contagem inicial" do MANUAL
   * (cap. 12) — sem ele, um item recém-importado mostraria saldo zero como se
   * alguém tivesse ido à prateleira e encontrado zero.
   */
  readonly semContagem: boolean
}

/**
 * **última Contagem + entradas − saídas ± ajustes** (regra 11).
 *
 * Nunca um campo. Um `itens.saldo` gravado seria um segundo número para a
 * mesma pergunta, e o segundo é o que fica errado — é a mesma razão pela qual
 * `programas` não guarda `recebido`.
 *
 * **O saldo NÃO é clampado em zero**, e isto diverge do protótipo
 * (`Math.max(0, …)` em `saldoItem`). Saldo negativo significa mais saída
 * registrada do que havia — lançamento duplicado, contagem errada, ou consumo
 * sem entrada. Mostrar zero esconde o incidente exatamente onde ele seria
 * visto.
 */
export function saldoDerivado(
  movs: readonly MovimentoDeEstoque[],
  /** A unidade do saldo do item (`unidadeDoSaldo`): só rotula, não converte. */
  medida: string,
): SaldoDoItem {
  const { contagem, depois } = desdeAUltimaContagem(movs)
  const total = somaDe(contagem) + somaDe(depois)
  return { saldo: Quantidade.deMilesimos(total, medida), semContagem: contagem.length === 0 }
}

export type LoteComSaldo = { readonly lote: string; readonly saldo: Quantidade }

/**
 * Os lotes com saldo positivo, **em ordem de validade** — o FIFO inteiro.
 *
 * A última contagem reinicia a história por lote também, e isso importa: um
 * lote que a equipe não encontrou na prateleira deixa de ser oferecido para a
 * próxima dose. Sem isso, a enfermagem procuraria um frasco que não está lá.
 *
 * **O que esta função deliberadamente NÃO faz:** distribuir uma saída sem lote
 * informado entre os lotes que vencem antes. O protótipo faz isso em
 * `validadesItem`, e o efeito é um saldo por lote que não corresponde a
 * movimento nenhum — o número muda quando alguém informa o lote de uma saída
 * antiga. Aqui a saída **sempre** carrega o lote quando o item controla
 * validade (a migration cobra com um `CHECK`), e saída sem lote some do
 * agrupamento em vez de ser imputada a um lote que ninguém escolheu.
 */
export function lotesComSaldo(
  movs: readonly MovimentoDeEstoque[],
  medida: string,
): LoteComSaldo[] {
  const { contagem, depois } = desdeAUltimaContagem(movs)
  const porLote = new Map<string, bigint>()
  const somar = (lote: string | null, q: bigint) => {
    if (lote === null) return
    porLote.set(lote, (porLote.get(lote) ?? 0n) + q)
  }

  for (const m of contagem) somar(m.lote, m.milesimos)
  for (const m of depois) somar(m.lote, m.milesimos)

  return [...porLote.entries()]
    .filter(([, q]) => q > 0n)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([lote, q]) => ({ lote, saldo: Quantidade.deMilesimos(q, medida) }))
}

/**
 * O lote que **vence primeiro** entre os que têm saldo — FIFO de validade
 * (regra 15).
 *
 * É sugestão, e a tela deixa trocar: o MANUAL diz *"o lote vem sugerido pelo
 * que vence primeiro e pode ser trocado"*. `null` = o item não tem lote
 * nenhum, e isso não é erro.
 */
export function loteSugerido(
  movs: readonly MovimentoDeEstoque[],
  medida: string,
): string | null {
  return lotesComSaldo(movs, medida)[0]?.lote ?? null
}
