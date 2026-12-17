import { erro, erroDe, ok, type Result } from '@fir/domain'
import { Injectable } from '@nestjs/common'
import { filhosDiretos, lerXml, primeiro, textoDe, todos, XmlInvalido } from './xml'

/**
 * **O seam `LeitorDeNota`** (CLAUDE.md §5) — do XML da NF-e para linhas.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * ELE NÃO TOCA O BANCO, E É POR ISSO QUE ELE É UM SEAM
 *
 * O que entra é texto; o que sai são linhas com quantidade inteira em
 * milésimos e dinheiro inteiro em centavos. Nenhuma consulta, nenhum id de
 * item: o CASAMENTO com o catálogo é de quem tem o catálogo
 * (`notas.service.ts`), e a leitura do XML é testável com um arquivo e nada
 * mais.
 *
 * O protótipo lê o XML no NAVEGADOR, com `DOMParser`. Aqui é no servidor por
 * duas razões, e as duas são regras: o casamento depende de dado do servidor
 * (os vínculos salvos), e o custo unitário é **dinheiro** — lido no navegador,
 * ele chegaria inteiro a quem não tem `valores` (regra 17).
 *
 * ────────────────────────────────────────────────────────────────────────────
 * NENHUM PONTO FLUTUANTE, EM NENHUM PASSO
 *
 * `qCom` vem como `"3.0000"` e `vUnCom` como `"1520.00"`. O protótipo faz
 * `Number(...)` nos dois e depois `Math.round(x * 100) / 100` — a assinatura
 * que o CLAUDE.md proíbe. Aqui os dois são lidos **do texto dos dígitos**,
 * direto para inteiro: milésimos para quantidade (regra 8) e centavos para
 * dinheiro (regra 1).
 * ────────────────────────────────────────────────────────────────────────────
 */

export type LinhaLidaDaNota = {
  /** `cProd` — o código do produto no fornecedor. */
  readonly codigo: string
  /** `xProd` — a descrição como o fornecedor a escreve. */
  readonly descricao: string
  /** `uCom` — a unidade da nota: CX, UN, FR. */
  readonly unidadeDaNota: string
  /** `qCom` (ou `qLote` na linha de rastro), em MILÉSIMOS. */
  readonly quantidade: bigint
  /** `vUnCom` em CENTAVOS, por unidade da NOTA. */
  readonly valorUnitario: bigint
  /** `nLote` — o lote do fabricante, texto. Informativo. */
  readonly loteDoFabricante: string
  /** `dVal` — a validade, que é o LOTE do nosso modelo. */
  readonly validade: string | null
}

export type NotaLidaDoXml = {
  /** A chave de acesso: 44 dígitos, do atributo `Id` de `infNFe`. */
  readonly chave: string | null
  readonly numero: string
  readonly fornecedor: string
  readonly cnpj: string
  /** `dhEmi`/`dEmi`, só o dia. */
  readonly dia: string | null
  readonly linhas: readonly LinhaLidaDaNota[]
}

export abstract class LeitorDeNota {
  abstract ler(xml: string): Result<NotaLidaDoXml>
}

/**
 * `"3.0000"` → `3000n`. **Milésimos, do texto, sem float** (regra 8).
 *
 * A NF-e declara `qCom` com quatro casas. As três primeiras cabem em
 * milésimos; a quarta, quando é **zero**, não é informação. Quando ela é
 * diferente de zero, isto é **erro** e não arredondamento: uma nota que
 * entrega 0,0001 caixa de alguma coisa precisa de alguém olhando, não de um
 * `Math.round` que faz a quantidade virar outra (regra 8, e o legado está
 * cheio de `Math.round(x * 1000) / 1000`).
 */
export function milesimosDeTexto(bruto: string): bigint | null {
  const s = bruto.trim().replace(',', '.')
  const m = /^(\d+)(?:\.(\d*))?$/.exec(s)
  if (m === null) return null
  const decimais = m[2] ?? ''
  if (decimais.length > 3 && /[1-9]/.test(decimais.slice(3))) return null
  return BigInt(m[1]!) * 1_000n + BigInt(decimais.slice(0, 3).padEnd(3, '0') || '0')
}

/**
 * `"1520.00"` → `152000n`. **Centavos, do texto, sem float** (regra 1).
 *
 * A NF-e permite até dez casas em `vUnCom`, e o preço unitário de um item que
 * vem em caixa de mil frequentemente usa quatro. A terceira casa em diante é
 * **arredondada para o mais próximo**, com aritmética inteira — e isto é
 * deliberado: `custo` é **preço de referência** do item (alimenta a curva ABC
 * e o "valor em estoque"), não dinheiro que se moveu. Nenhum recebimento,
 * nenhum pagamento e nenhuma conferência de caixa passa por aqui.
 */
export function centavosDeTexto(bruto: string): bigint | null {
  const s = bruto.trim().replace(',', '.')
  const m = /^(\d+)(?:\.(\d*))?$/.exec(s)
  if (m === null) return null
  const decimais = (m[2] ?? '').padEnd(3, '0')
  const centavos = BigInt(m[1]!) * 100n + BigInt(decimais.slice(0, 2))
  // Arredondamento para o mais próximo, por comparação de dígito — nunca
  // `Math.round` sobre um float.
  return Number(decimais[2]) >= 5 ? centavos + 1n : centavos
}

/**
 * Os tetos do leiaute da NF-e (Manual de Orientação do Contribuinte, 4.00):
 * até **990** itens (`nItem` 1–990), `cProd` com até **60** caracteres e
 * `xProd` com até **120**. Nota acima do teto de itens não é NF-e — é recusada,
 * não lida pela metade. Código e descrição são cortados no teto, como já se
 * corta `numero` e `fornecedor`: nenhum texto do fornecedor chega à tela e ao
 * banco com tamanho arbitrário (achado F4).
 */
export const MAX_ITENS_NA_NOTA = 990
const MAX_CPROD = 60
const MAX_XPROD = 120

const soDigitos = (s: string) => s.replace(/\D/g, '')

const dia = (bruto: string): string | null => {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(bruto.trim())
  return m === null ? null : m[1]!
}

@Injectable()
export class LeitorDeNotaXml extends LeitorDeNota {
  ler(xml: string): Result<NotaLidaDoXml> {
    let raiz
    try {
      raiz = lerXml(xml)
    } catch (e) {
      return erro(
        erroDe(
          'NotaIlegivel',
          e instanceof XmlInvalido
            ? `O arquivo não é um XML válido. ${e.message}`
            : 'O arquivo não é um XML válido.',
        ),
      )
    }

    const inf = primeiro(raiz, 'infNFe')
    // NFS-e é nota de SERVIÇO (a farmácia de manipulação emite assim): não
    // traz produto, quantidade nem lote — só a discriminação do serviço. Não
    // há o que ler para o estoque, e a recepção precisa saber o caminho:
    // lançar a nota digitada. `CompNfse`/`InfNfse` é o padrão ABRASF (GISS e
    // a maioria das prefeituras); `infNFSe` é o da NFS-e nacional.
    if (
      inf === null &&
      ['CompNfse', 'Nfse', 'InfNfse', 'NFSe', 'infNFSe'].some((n) => primeiro(raiz, n) !== null)
    ) {
      return erro(
        erroDe(
          'NotaIlegivel',
          'Este XML é de NFS-e (nota de serviço, comum em farmácia de manipulação). ' +
            'Ela não traz a lista de produtos com quantidade e lote, então não dá para ler. ' +
            'Use "Não tenho o XML" e lance os itens à mão.',
        ),
      )
    }
    if (inf === null) {
      return erro(
        erroDe(
          'NotaIlegivel',
          'Não parece um XML de NF-e (nota fiscal eletrônica). ' +
            'O arquivo que o fornecedor envia tem um elemento <infNFe>.',
        ),
      )
    }

    const ide = primeiro(inf, 'ide')
    const emit = primeiro(inf, 'emit')
    const chaveBruta = soDigitos(inf.atributos['Id'] ?? inf.atributos['id'] ?? '')

    const linhas: LinhaLidaDaNota[] = []
    const problemas: string[] = []

    const dets = filhosDiretos(inf, 'det')
    if (dets.length > MAX_ITENS_NA_NOTA) {
      return erro(
        erroDe(
          'NotaIlegivel',
          `A nota tem ${dets.length} itens; uma NF-e tem no máximo ${MAX_ITENS_NA_NOTA}. ` +
            'Confira o XML com o fornecedor.',
        ),
      )
    }

    for (const det of dets) {
      const prod = primeiro(det, 'prod')
      if (prod === null) continue

      const descricao = textoDe(prod, 'xProd').slice(0, MAX_XPROD)
      const quantidade = milesimosDeTexto(textoDe(prod, 'qCom'))
      const valor = centavosDeTexto(textoDe(prod, 'vUnCom') || '0')
      if (quantidade === null || valor === null) {
        problemas.push(descricao || textoDe(prod, 'cProd').slice(0, MAX_CPROD))
        continue
      }
      const base = {
        codigo: textoDe(prod, 'cProd').slice(0, MAX_CPROD),
        descricao,
        unidadeDaNota: textoDe(prod, 'uCom'),
        valorUnitario: valor,
      }

      // `rastro` é o bloco de rastreabilidade de MEDICAMENTO: uma entrada por
      // LOTE, cada uma com sua quantidade e validade. É exatamente a forma do
      // nosso modelo (lote = validade), e ignorá-lo faria três lotes virarem
      // uma entrada só — e aí o FIFO de validade passaria a apontar para o
      // lote errado.
      const rastros = todos(prod, 'rastro')
      if (rastros.length === 0) {
        linhas.push({
          ...base,
          quantidade,
          loteDoFabricante: '',
          validade: dia(textoDe(prod, 'dVal')),
        })
        continue
      }
      for (const r of rastros) {
        const doLote = milesimosDeTexto(textoDe(r, 'qLote'))
        linhas.push({
          ...base,
          quantidade: doLote ?? quantidade,
          loteDoFabricante: textoDe(r, 'nLote'),
          validade: dia(textoDe(r, 'dVal')),
        })
      }
    }

    if (problemas.length > 0) {
      return erro(
        erroDe(
          'NotaIlegivel',
          `A quantidade ou o valor de "${problemas[0]!}" não está num formato que eu leia. ` +
            'Confira o XML com o fornecedor.',
        ),
      )
    }
    if (linhas.length === 0) {
      return erro(erroDe('NotaIlegivel', 'Nenhum produto encontrado na nota.'))
    }

    return ok({
      chave: chaveBruta.length === 44 ? chaveBruta : null,
      numero: textoDe(ide, 'nNF').slice(0, 20),
      // `xFant` é o nome fantasia e é como a clínica chama o fornecedor;
      // `xNome` é a razão social. O protótipo prefere o fantasia, e está certo:
      // quem recebe a caixa reconhece "Saúde Nordeste", não "Distribuidora
      // Saúde Nordeste Comércio de Medicamentos Ltda".
      fornecedor: (textoDe(emit, 'xFant') || textoDe(emit, 'xNome')).slice(0, 80),
      cnpj: soDigitos(textoDe(emit, 'CNPJ')).slice(0, 14),
      dia: dia(textoDe(ide, 'dhEmi') || textoDe(ide, 'dEmi')),
      linhas,
    })
  }
}
