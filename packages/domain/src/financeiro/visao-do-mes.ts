import { atingimentoDaMetaDoMes, type MedidaDaMeta } from './meta-medida'
import { Dinheiro } from '../dinheiro'
import { somarDias } from '../relogio'
import {
  type CategoriaDaClinica,
  categoriasEmOrdem,
  FORMA_NAO_INFORMADA,
  type TipoDeDespesa,
} from './contas'

/** O que foi pago no mês. `valor` já é o **valor pago**, não o da conta. */
/**
 * Uma conta paga no mês. `forma` é a forma EFETIVAMENTE usada (`forma_pagamento`),
 * `''` quando o Paguei não informou — opcional só para quem monta a entrada sem
 * ela (o mês anterior, que não alimenta o bloco por forma).
 */
export type DespesaPaga = { readonly categoria: string; readonly valor: Dinheiro; readonly forma?: string }
/**
 * Um recebimento do mês. `forma` é opcional de propósito: com as PARTES
 * (`recebimento_partes`) a forma deixou de ser do recebimento — quem pergunta
 * "por forma" lê `conferidos`, que são partes. `recebido` é UM item por
 * recebimento, com `r.valor`: a receita conta cada pagamento uma vez.
 */
export type RecebimentoDoMes = { readonly valor: Dinheiro; readonly forma?: string }
/** Uma outra entrada do mês (não é de paciente). Só o valor importa aqui. */
export type OutraEntradaDoMes = { readonly valor: Dinheiro }
export type ContaEmAberto = { readonly valor: Dinheiro; readonly vencida: boolean }
/**
 * `semDiferenca`: toda forma conferida igual (I-15, ADR de `caixasDoMes`).
 * Sem ele, cai na regra antiga (a soma do caixa), que só os testes puros usam.
 */
export type CaixaDoMes = { readonly diferenca: Dinheiro; readonly semDiferenca?: boolean }

export type EntradaDaVisao = {
  readonly recebido: readonly RecebimentoDoMes[]
  /**
   * Os recebimentos do mês que caem em dias **com o caixa já fechado**.
   *
   * É este subconjunto, e não `recebido`, que alimenta `porForma` — **regra
   * 6**. O mês corrente contém o dia de hoje, e um agregado por forma de
   * pagamento de um dia cujo caixa está aberto **é o esperado com outra
   * etiqueta**: a pessoa que vai contar a gaveta abriria a Visão do mês e
   * leria quanto o sistema espera em Pix.
   *
   * Num mês fechado os dois são a mesma lista. Num mês em curso eles diferem
   * exatamente pelos dias que ninguém conferiu — e a tela diz isso, com
   * `porFormaAteODia` e `porFormaDiasSemCaixa`, em vez de mostrar um número
   * que não fecha com o total.
   */
  readonly conferidos: readonly LinhaDeForma[]
  /** O último dia do mês com caixa fechado. `null` = nenhum. */
  readonly conferidoAte: string | null
  /** Quantos dias do mês tiveram recebimento e ainda não têm caixa fechado. */
  readonly diasSemCaixa: number
  /**
   * Só o total — é a única coisa que o mês anterior entrega aqui (a seta do
   * "vs. setembro"). `pagasMesAnterior` vem como LISTA porque a tela compara
   * **por categoria**, e um total não se parte de volta em categorias.
   */
  readonly recebidoMesAnterior: Dinheiro
  readonly pagas: readonly DespesaPaga[]
  readonly pagasMesAnterior: readonly DespesaPaga[]
  /**
   * As OUTRAS ENTRADAS do mês (dinheiro que não é de paciente). Entram só no
   * resultado — nunca em `recebido`, em meta nem em percentual da meta.
   */
  readonly outrasEntradas?: readonly OutraEntradaDoMes[]
  /**
   * As categorias que a clínica incluiu (ativas E desativadas: conta antiga
   * de categoria desativada continua contando na linha dela). Sem elas, o
   * nome cai em `Outras despesas`, como qualquer nome desconhecido.
   */
  readonly categoriasDaClinica?: readonly CategoriaDaClinica[]
  readonly aPagar: readonly ContaEmAberto[]
  /** Saldo a receber dos pacientes — soma dos `total` de `saldoEmAberto`. */
  readonly aReceber: Dinheiro
  readonly meta: Dinheiro | null
  /**
   * O valor contra o qual a meta é medida, já escolhido por `medidoParaAMeta`
   * (o recebido da FIR ou o faturamento do MedX, conforme a régua gravada com
   * a meta). `null`: não há como medir (MedX com leitura incompleta). A Visão
   * do mês NÃO escolhe a fonte: é o mesmo número que a rota `/meta` usa.
   */
  readonly medidoParaAMeta: Dinheiro | null
  readonly medidaDaMeta: MedidaDaMeta
  readonly caixas: readonly CaixaDoMes[]
  readonly diasUteis: number
  /** O denominador de `caixasSemDiferenca` (o mesmo conjunto do numerador). */
  readonly diasDaConferencia?: number
}

/**
 * A comparação com o mês anterior mora num objeto ANINHADO, e não em campos
 * `…MesAnterior` ao lado.
 *
 * `CAMPOS_MONETARIOS` é uma lista de nomes, e `valorMesAnterior`,
 * `recebidoMesAnterior` e `despesasPagasMesAnterior` seriam três nomes novos
 * que dizem a mesma coisa que três já registrados. Lista que cresce por
 * quase-duplicata é lista que apodrece — e o interceptor desce no objeto
 * aninhado sozinho, onde as chaves voltam a ser `valor`, `recebido` e
 * `despesasPagas`.
 */
export type LinhaDeCategoria = {
  readonly categoria: string
  readonly tipo: TipoDeDespesa
  readonly valor: Dinheiro
  readonly mesAnterior: { readonly valor: Dinheiro }
  /** Fatia desta categoria no total de despesas pagas. `null` se nada foi pago. */
  readonly percentual: number | null
}

export type LinhaDeForma = { readonly forma: string; readonly valor: Dinheiro }

export type ResumoDeCaixa = {
  readonly fechados: number
  readonly diasUteis: number
  readonly comDiferenca: number
  readonly diferenca: Dinheiro
  /** Úteis até ontem + hoje se fechado + não úteis com caixa (I-15). `null` = não informado. */
  readonly diasDaConferencia: number | null
}

export type VisaoDoMes = {
  readonly recebido: Dinheiro
  readonly quantidadeDeRecebimentos: number
  /** Linha própria, separada de `recebido`. Sem `valores`, a redação a apaga. */
  readonly outrasEntradas: Dinheiro
  readonly quantidadeDeOutrasEntradas: number
  /**
   * Recebido por forma — **só dos dias já conferidos**. Ver `conferidos`, em
   * `EntradaDaVisao`: esta é a regra 6 dentro da Visão do mês.
   *
   * A soma destas linhas **não** é `recebido` num mês em curso, e isso é
   * deliberado e dito na tela. Um número que fecha por acidente é pior que um
   * número que declara o seu recorte.
   */
  readonly porForma: readonly LinhaDeForma[]
  readonly porFormaAteODia: string | null
  readonly porFormaDiasSemCaixa: number

  /**
   * As despesas pagas no mês, por forma de pagamento (ADR 0020). Segunda
   * partição das MESMAS contas de `porCategoria`: as duas somam `despesasPagas`.
   */
  readonly pagoPorForma: readonly LinhaDeForma[]

  /** Ver a nota em `LinhaDeCategoria`: aninhado, e não `…MesAnterior` ao lado. */
  readonly mesAnterior: { readonly recebido: Dinheiro; readonly despesasPagas: Dinheiro }

  readonly despesasPagas: Dinheiro
  readonly quantidadeDePagas: number
  readonly porCategoria: readonly LinhaDeCategoria[]
  readonly fixas: Dinheiro
  readonly variaveis: Dinheiro
  readonly percentualFixas: number | null
  readonly percentualVariaveis: number | null

  /**
   * `recebido + outrasEntradas − despesasPagas`. Pode ser negativo. As duas
   * parcelas de entrada ficam visíveis separadas (`recebido`, `outrasEntradas`).
   *
   * **Não se chama `resultado`**, e isso não é estilo. `CAMPOS_MONETARIOS` é
   * uma lista de NOMES, e o interceptor apaga toda chave com esses nomes em
   * qualquer profundidade de qualquer resposta. `TarefaNaLista.resultado` já
   * existe e é o desfecho do atendimento — um texto ("Compareceu"). Registrar
   * `resultado` como monetário apagaria o desfecho de toda tarefa para quem
   * não tem `valores`, sem erro nenhum. Medido: foi o que a varredura
   * `teste/redacao-de-valores.test.ts` acusou.
   */
  readonly resultadoDoMes: Dinheiro
  readonly percentualDoResultado: number | null

  readonly aPagar: Dinheiro
  readonly quantidadeAPagar: number
  readonly quantidadeVencidas: number
  readonly aReceber: Dinheiro

  readonly meta: Dinheiro | null
  /** Com que régua a meta é medida, e o valor medido. `recebido` é sempre o da FIR. */
  readonly medidaDaMeta: MedidaDaMeta
  readonly medido: Dinheiro | null
  /** `meta − medido`, limitado a zero: é o "faltam R$ X" da barra. */
  readonly metaRestante: Dinheiro | null
  readonly percentualDaMeta: number | null

  readonly caixa: ResumoDeCaixa
}

/** Divisão inteira com piso — `/` de `bigint` TRUNCA para zero, e isso quebra o negativo. */
function comPiso(a: bigint, b: bigint): bigint {
  const q = a / b
  return a % b !== 0n && a < 0n !== b < 0n ? q - 1n : q
}

/**
 * Percentual arredondado para o inteiro mais próximo, **sem passar por
 * `float`**.
 *
 * `Math.round(a / b * 100)` é a assinatura do protótipo. Ela está errada por
 * dois motivos: `a` e `b` são `bigint` de centavos e `Number(a)` perde
 * precisão acima de 2^53; e meio por cento a mais ou a menos muda o número que
 * a clínica lê na barra da meta.
 *
 * `(2·a·100 + b) / (2·b)`, com piso, é arredondamento para o mais próximo,
 * meio **para cima** — a mesma regra do `Math.round`, inclusive para
 * negativos (`Math.round(-66.5) === -66`), que é o caso do resultado do mês
 * quando a clínica fecha no vermelho.
 *
 * Denominador zero devolve `null`, não zero: meta zero não tem percentual, e
 * um `0` na barra diria "nada atingido" para quem não definiu meta nenhuma.
 *
 * O que esta função **não** garante: o retorno é `number`, então uma razão
 * que ultrapasse 2^53 por cento (recebido um quatrilhão de vezes a meta)
 * perde precisão na conversão final. É a única perda que sobra, e ela está
 * fora de qualquer faixa que dinheiro de clínica alcance.
 */
export function percentualInteiro(numerador: bigint, denominador: bigint): number | null {
  if (denominador <= 0n) return null
  return Number(comPiso(2n * numerador * 100n + denominador, 2n * denominador))
}

const soma = (xs: readonly { readonly valor: Dinheiro }[]): Dinheiro =>
  xs.reduce((s, x) => s.mais(x.valor), Dinheiro.zero())

/**
 * A categoria que o lançamento conta, com `Outras despesas` como rede.
 *
 * A coluna do banco é `text` — acrescentar uma categoria para uma clínica não
 * pode exigir migration —, então um nome fora da lista é possível. Descartá-lo
 * quebraria `fixas + variáveis === despesasPagas` em silêncio, que é o buraco
 * do `porCat` do protótipo: ele mapeia **sobre** `CATEGORIAS_DESP` e o que não
 * está lá some da tela sem sair do total. `Outras despesas` é o mesmo destino
 * que a importação do protótipo já dá (linha 1341).
 */
function totalPorCategoria(
  pagas: readonly DespesaPaga[],
  conhecidas: ReadonlySet<string>,
  rede: string,
): Map<string, Dinheiro> {
  const m = new Map<string, Dinheiro>()
  for (const p of pagas) {
    const k = conhecidas.has(p.categoria) ? p.categoria : rede
    m.set(k, (m.get(k) ?? Dinheiro.zero()).mais(p.valor))
  }
  return m
}

/**
 * Dias úteis (segunda a sexta) do dia 1 do mês até `hoje`, inclusive.
 *
 * Mora no domínio, e não numa consulta, porque é a referência que a clínica usa
 * para ler a meta ("18 dias úteis passados") — e um laço de data escrito dentro
 * de um serviço é um laço de data que a segunda tela reescreve diferente.
 * Feriado não entra: o protótipo também não os conhece, e inventá-los aqui
 * exigiria um calendário por município que o produto não tem.
 */
export function diasUteisAte(mes: string, hoje: string): number {
  let n = 0
  let d = `${mes}-01`
  while (d.slice(0, 7) === mes && d <= hoje) {
    const dia = new Date(`${d}T00:00:00Z`).getUTCDay()
    if (dia >= 1 && dia <= 5) n++
    d = somarDias(d, 1)
  }
  return n
}

/**
 * A agregação inteira do mês, pura, sobre listas **já filtradas pela janela**
 * pelo repositório. O front não soma nada (`docs/design.md` §5).
 *
 * Não há divisão de valor aqui: nenhum número é repartido em parcelas, então
 * `Dinheiro.ratear` não é usado, e a propriedade `max − min <= 1` não tem
 * onde se aplicar. As propriedades que valem são as de **fechamento de
 * totais** — e são elas que pegam o erro real deste módulo, que é uma
 * categoria sumir da soma.
 */
export function visaoDoMes(entrada: EntradaDaVisao): VisaoDoMes {
  const recebido = soma(entrada.recebido)
  const outras = soma(entrada.outrasEntradas ?? [])
  const despesasPagas = soma(entrada.pagas)

  const porFormaMapa = new Map<string, Dinheiro>()
  // `conferidos`, nunca `recebido`: regra 6. Ver a nota em `EntradaDaVisao`.
  for (const r of entrada.conferidos) {
    // A parte de forma VAZIA (legado migrado da v20) sai com o MESMO rótulo do
    // painel e das contas: "Não informada" (R2). Uma chave `''` seria uma linha
    // sem nome na tela.
    const k = r.forma.trim() === '' ? FORMA_NAO_INFORMADA : r.forma
    porFormaMapa.set(k, (porFormaMapa.get(k) ?? Dinheiro.zero()).mais(r.valor))
  }
  const porForma: LinhaDeForma[] = [...porFormaMapa]
    .map(([forma, valor]) => ({ forma, valor }))
    .sort((a, b) => (b.valor.centavos > a.valor.centavos ? 1 : b.valor.centavos < a.valor.centavos ? -1 : a.forma.localeCompare(b.forma)))

  // PAGO POR FORMA (ADR 0020): da MESMA lista `entrada.pagas` que forma
  // `despesasPagas`, agrupada pelo TEXTO GRAVADO — nunca percorrendo
  // `FORMAS_DE_SAIDA`. Uma forma fora da lista (legada, renomeada) ganha
  // linha própria; percorrer a lista a faria sumir da soma, que é o defeito
  // do `porCat` do protótipo.
  const pagoMapa = new Map<string, Dinheiro>()
  for (const p of entrada.pagas) {
    const gravada = (p.forma ?? '').trim()
    const k = gravada === '' ? FORMA_NAO_INFORMADA : gravada
    pagoMapa.set(k, (pagoMapa.get(k) ?? Dinheiro.zero()).mais(p.valor))
  }
  const pagoPorForma: LinhaDeForma[] = [...pagoMapa]
    .filter(([, valor]) => !valor.ehZero())
    .map(([forma, valor]) => ({ forma, valor }))
    .sort((a, b) =>
      b.valor.centavos > a.valor.centavos
        ? 1
        : b.valor.centavos < a.valor.centavos
          ? -1
          : a.forma.localeCompare(b.forma, 'pt-BR'),
    )

  // As dez fixas e as da clínica; `Outras despesas` (a última) é a rede.
  const categorias = categoriasEmOrdem(entrada.categoriasDaClinica ?? [])
  const conhecidas = new Set(categorias.map((c) => c.nome))
  const rede = categorias[categorias.length - 1]!.nome
  const doMes = totalPorCategoria(entrada.pagas, conhecidas, rede)
  const doAnterior = totalPorCategoria(entrada.pagasMesAnterior, conhecidas, rede)

  // Na ordem da tabela — fixas antes das variáveis —, e só as que tiveram
  // movimento num dos dois meses: a tela compara, e uma linha de dois zeros
  // não compara nada.
  const porCategoria: LinhaDeCategoria[] = categorias.map((cat) => ({
    categoria: cat.nome,
    tipo: cat.tipo,
    valor: doMes.get(cat.nome) ?? Dinheiro.zero(),
    mesAnterior: { valor: doAnterior.get(cat.nome) ?? Dinheiro.zero() },
    percentual: percentualInteiro(
      (doMes.get(cat.nome) ?? Dinheiro.zero()).centavos,
      despesasPagas.centavos,
    ),
  })).filter((x) => !x.valor.ehZero() || !x.mesAnterior.valor.ehZero())

  // Somadas sobre a MESMA lista de categorias que a tela mostra, nunca sobre
  // `entrada.pagas` de novo: duas somas da mesma coisa são duas somas que um
  // dia discordam.
  const fixas = soma(porCategoria.filter((x) => x.tipo === 'fixa'))
  const variaveis = soma(porCategoria.filter((x) => x.tipo === 'variavel'))

  const resultado = recebido.mais(outras).menos(despesasPagas)
  const atingimento = atingimentoDaMetaDoMes(entrada.meta, entrada.medidoParaAMeta)

  const comDiferenca = entrada.caixas.filter((c) =>
    c.semDiferenca === undefined ? !c.diferenca.ehZero() : !c.semDiferenca,
  ).length

  return {
    recebido,
    quantidadeDeRecebimentos: entrada.recebido.length,
    outrasEntradas: outras,
    quantidadeDeOutrasEntradas: (entrada.outrasEntradas ?? []).length,
    porForma,
    porFormaAteODia: entrada.conferidoAte,
    porFormaDiasSemCaixa: entrada.diasSemCaixa,
    pagoPorForma,

    mesAnterior: {
      recebido: entrada.recebidoMesAnterior,
      despesasPagas: soma(entrada.pagasMesAnterior),
    },

    despesasPagas,
    quantidadeDePagas: entrada.pagas.length,
    porCategoria,
    fixas,
    variaveis,
    percentualFixas: percentualInteiro(fixas.centavos, despesasPagas.centavos),
    percentualVariaveis: percentualInteiro(variaveis.centavos, despesasPagas.centavos),

    resultadoDoMes: resultado,
    percentualDoResultado: percentualInteiro(resultado.centavos, recebido.centavos),

    aPagar: soma(entrada.aPagar),
    quantidadeAPagar: entrada.aPagar.length,
    quantidadeVencidas: entrada.aPagar.filter((x) => x.vencida).length,
    aReceber: entrada.aReceber,

    meta: entrada.meta,
    medidaDaMeta: entrada.medidaDaMeta,
    medido: entrada.medidoParaAMeta,
    metaRestante: atingimento.metaRestante,
    percentualDaMeta: atingimento.percentual,

    caixa: {
      fechados: entrada.caixas.length,
      diasUteis: entrada.diasUteis,
      comDiferenca,
      diferenca: entrada.caixas.reduce((s, c) => s.mais(c.diferenca), Dinheiro.zero()),
      diasDaConferencia: entrada.diasDaConferencia ?? null,
    },
  }
}
