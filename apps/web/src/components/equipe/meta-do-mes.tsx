'use client'

import type { MetaDePessoa } from '@fir/contracts'
import { MAX_OBSERVACAO_DA_META, type TipoDeIndicador } from '@fir/domain'
import { formatarDinheiro } from '@fir/ui'
import { useState } from 'react'
import { centavosDoTexto, textoDeCentavos } from '@/lib/dinheiro-digitado'
import { centavos, larguraDaBarra } from '@/lib/financeiro'

/**
 * O corpo de criar OU editar uma meta — o alvo, na escala da meta.
 *
 * `unidade` só na manual (0126); `observacaoDaMeta` só quando quem edita tem
 * `valores` — AUSENTE é "não mexer", e é o que impede quem não vê a premiação
 * de apagá-la ao corrigir o alvo.
 */
export type CorpoDaMeta = {
  indicador: MetaDePessoa['indicador']
  nome: string
  unidade?: TipoDeIndicador
  metaEmNumero: number | null
  metaEmDinheiro: string | null
  observacaoDaMeta?: string | null
}

/** O corpo de lançar o resultado da manual: um campo só, na escala da meta. */
export type CorpoDoRealizado = { realizadoEmNumero: number | null } | { realizadoEmDinheiro: string | null }

/** A linha da meta que é AÇÃO DA EQUIPE de um KPI (0127). */
export const textoDoIndicadorLigado = (kpiNome: string): string => `Ligada ao indicador ${kpiNome}`

/** O rótulo curto da escala, ao lado do campo. */
export const rotuloDaEscala = (tipo: TipoDeIndicador): string =>
  tipo === 'pct' ? '(%)' : tipo === 'valor' ? '(R$)' : '(quantidade)'

/**
 * O ALVO DIGITADO → os dois campos do corpo, na escala da meta. Puro, e o
 * mesmo para criar e para editar.
 *
 * Reais por `centavosDoTexto` — a ÚNICA leitura de dinheiro digitado do front
 * (ver `lib/dinheiro-digitado.ts`): "2.000" é dois mil reais, como se digita
 * no balcão, nunca `Number("2.000") * 100` (que lê "2.000" como 2 e grava
 * R$ 2,00 — 1000x menor, em silêncio). Quantidade e percentual são INTEIROS:
 * "7,5" é recusado, não arredondado — 7 ou 8 é a gestora quem decide.
 */
export function alvoDigitado(
  tipo: TipoDeIndicador,
  texto: string,
): { metaEmDinheiro: string | null; metaEmNumero: number | null } | { erro: string } {
  if (tipo === 'valor') {
    const c = centavosDoTexto(texto)
    if (c === null || c <= 0n) return { erro: 'Informe a meta em reais — um valor maior que zero.' }
    return { metaEmDinheiro: String(c), metaEmNumero: null }
  }
  const t = texto.trim()
  if (!/^\d+$/.test(t) || Number(t) <= 0) return { erro: 'Informe a meta — um número inteiro maior que zero.' }
  const n = Number(t)
  if (tipo === 'pct' && n > 100) return { erro: 'A meta de percentual vai até 100%.' }
  return { metaEmDinheiro: null, metaEmNumero: n }
}

/**
 * O RESULTADO DIGITADO na manual → o corpo. Vazio LIMPA (`null`), e o campo
 * de `null` é o da escala da meta — o servidor recusa o outro (422).
 */
export function realizadoDigitado(tipo: TipoDeIndicador, texto: string): CorpoDoRealizado | { erro: string } {
  const t = texto.trim()
  if (tipo === 'valor') {
    if (t === '') return { realizadoEmDinheiro: null }
    const c = centavosDoTexto(t)
    if (c === null || c < 0n) return { erro: 'Informe o resultado em reais.' }
    return { realizadoEmDinheiro: String(c) }
  }
  if (t === '') return { realizadoEmNumero: null }
  if (!/^\d+$/.test(t)) return { erro: 'Informe o resultado — um número inteiro.' }
  return { realizadoEmNumero: Number(t) }
}

/**
 * **UM CARTÃO DE META** — o mesmo em *Equipe › Metas* e em *Minhas metas*.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * ESTE COMPONENTE NÃO TEM UM ÚNICO `if` DE PERMISSÃO, E É O PONTO.
 *
 * A meta de `orc_valor` chega em `metaEmDinheiro`/`realizadoEmDinheiro`; as
 * outras oito em `metaEmNumero`/`realizadoEmNumero`. Sem a permissão
 * `valores`, o **servidor** apaga os dois primeiros (regra 17), e o que sobra
 * é `percentual` — que atravessa sempre, porque *"84% da meta"* não revela
 * quanto é a meta.
 *
 * Então a regra "sem `valores`, a meta entrega só o percentual" é verdade aqui
 * **sem a tela decidir nada**: ela desenha o que chegou. A única coisa que ela
 * faz com a redação é NOMEÁ-LA (ver `dinheiroOculto`, abaixo) — e nomear não é
 * decidir: o servidor já apagou o número, e dizer "meta em reais" não revela
 * quanto é. O protótipo calcula atingimento e média no navegador, em dois
 * lugares diferentes (`metaCardHtml` e `pesMetas`).
 * ────────────────────────────────────────────────────────────────────────────
 *
 * **O que esta tela NÃO calcula:** nem o realizado (são oito consultas), nem o
 * percentual, nem a média, nem o nome do indicador — todos vêm prontos.
 *
 * **390 px:** o nome em cima, o par `realizado de meta` e o percentual numa
 * linha que quebra, e a barra colada embaixo. Algarismos tabulares em todo
 * número (`docs/design.md`).
 */
export function MetaDoMes({
  meta,
  aoLancar,
  aoRemover,
  aoEditar,
  salvando,
  podeValores = false,
  mostrarIndicador = true,
}: {
  meta: MetaDePessoa
  /**
   * "Ligada ao indicador …" — `false` dentro do próprio detalhe do KPI, onde
   * dizer o nome do indicador em cada ação seria repetir o título da tela.
   */
  mostrarIndicador?: boolean
  /** `undefined` = somente leitura (é *Minhas metas*). */
  aoLancar?: (corpo: CorpoDoRealizado) => void
  aoRemover?: () => void
  aoEditar?: (corpo: CorpoDaMeta) => void
  salvando?: boolean
  /**
   * `temPerm(…, 'valores')` — só para OFERECER os campos que a API recusaria
   * (403): reais na unidade da manual e a observação/premiação. Não esconde
   * nada: o que é redigido já chegou `null` do servidor.
   */
  podeValores?: boolean
}) {
  const [editando, setEditando] = useState(false)
  /**
   * **O VALOR FOI REDIGIDO** — e a tela pode dizer isso sem vazar nada.
   *
   * `tipo === 'valor'` com `metaEmDinheiro === null` só acontece por uma
   * razão: o `RedacaoInterceptor` apagou o campo (regra 17). O contrato exige
   * `metaEmDinheiro > 0` em toda meta de `orc_valor`, então uma meta em reais
   * sem o número é uma meta em reais que quem olha não pode ver.
   *
   * **Medido no navegador, e é por isso que esta distinção existe:** sem ela a
   * tela mostrava *"Orçamentos fechados (valor) · meta —"*, que lê como "a
   * gestão esqueceu de definir a meta" e manda a pessoa cobrar uma coisa que
   * já foi feita. Dizer *"meta em reais"* não revela quanto é — o nome do
   * indicador já diz que ele é dinheiro.
   */
  const dinheiroOculto = meta.tipo === 'valor' && meta.metaEmDinheiro === null
  const alvo = textoDaMeta(meta, 'meta')
  const feito = textoDaMeta(meta, 'realizado')
  const faixa = faixaDoAtingimento(meta.percentual)

  return (
    <div className="meta-de-pessoa" data-faixa={faixa}>
      <div className="meta-de-pessoa-topo">
        <div>
          <b>{meta.nome}</b>
          <span className="muted">
            {meta.automatica ? 'calculada pela ferramenta' : 'lançamento manual'} ·{' '}
            {dinheiroOculto ? 'meta em reais, que seu perfil não mostra' : `meta ${alvo}`}
          </span>
          {/* A observação / premiação: chega `null` para quem não tem
              `valores` (redigida no servidor), e aí simplesmente não há linha. */}
          {meta.observacaoDaMeta === null ? null : (
            // `overflowWrap: anywhere`: um texto colado sem espaço (um link) não
            // pode empurrar a 390 px para o lado.
            <span style={{ fontSize: 12, overflowWrap: 'anywhere' }}>
              <span className="muted">Premiação:</span> {meta.observacaoDaMeta}
            </span>
          )}
          {/* A AÇÃO DA EQUIPE (0127): a meta serve a um KPI. `kpiNome` chega
              `null` quando não há vínculo, o KPI foi arquivado ou quem lê não
              o vê — o servidor decide, a tela só desenha. */}
          {mostrarIndicador && meta.kpiNome !== null ? (
            <span className="muted" style={{ overflowWrap: 'anywhere' }}>
              {textoDoIndicadorLigado(meta.kpiNome)}
            </span>
          ) : null}
        </div>
        <div className="meta-de-pessoa-valor">
          <b className="num">{feito}</b>
          <span className={`pill ${classeDaPilula(faixa)}`}>
            {meta.percentual === null ? 'sem dado' : `${meta.percentual}%`}
          </span>
        </div>
      </div>

      {/* A barra é um DESENHO e o número é o texto acima: a largura é um
          `width` que o servidor decidiu, nunca uma divisão feita aqui. */}
      <div
        className="barra"
        role="img"
        aria-label={
          meta.percentual === null ? 'sem dado no período' : `${meta.percentual}% da meta`
        }
      >
        <i style={{ width: larguraDaBarra(meta.percentual) }} />
      </div>

      {editando && aoEditar !== undefined ? (
        <EditarAlvo
          meta={meta}
          podeValores={podeValores}
          aoSalvar={(corpo) => {
            aoEditar(corpo)
            setEditando(false)
          }}
          aoCancelar={() => setEditando(false)}
          salvando={salvando === true}
        />
      ) : null}

      {aoLancar === undefined && aoRemover === undefined && aoEditar === undefined ? null : (
        <div className="meta-de-pessoa-acoes">
          {/*
            O campo de resultado existe SÓ na meta manual, e isso não é
            cosmético: o servidor responde 422 nas automáticas, com a razão. No
            protótipo o campo aparece em todas, a gravação "dá certo", e a
            leitura ignora o número — a gestora digita e acha que lançou.
          */}
          {/* Na manual em reais sem `valores`, lançar também some: o servidor
              recusa (403) — com o resultado escolhido, o percentual entregaria
              o alvo. */}
          {meta.automatica || aoLancar === undefined || dinheiroOculto ? null : (
            <LancarResultado meta={meta} aoLancar={aoLancar} salvando={salvando === true} />
          )}
          {/*
            **Editar some quando o valor foi redigido** (regra 17): sem
            `valores`, `metaEmDinheiro` chega `null` e um "Editar" aqui
            convidaria a pessoa a digitar um número novo por cima de um alvo
            que ela não pode ver — a edição substituiria o alvo real por um
            chute, em vez de recusar.
          */}
          {aoEditar === undefined || editando || dinheiroOculto ? null : (
            <button
              type="button"
              className="link"
              onClick={() => setEditando(true)}
              disabled={salvando === true}
            >
              Editar
            </button>
          )}
          {aoRemover === undefined ? null : (
            <button
              type="button"
              className="link perigo"
              onClick={aoRemover}
              disabled={salvando === true}
            >
              Remover
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** O formulário inline de editar o alvo — mesma escala e regras da criação. */
function EditarAlvo({
  meta,
  podeValores,
  aoSalvar,
  aoCancelar,
  salvando,
}: {
  meta: MetaDePessoa
  podeValores: boolean
  aoSalvar: (corpo: CorpoDaMeta) => void
  aoCancelar: () => void
  salvando: boolean
}) {
  const manual = meta.indicador === 'manual'
  const [nome, setNome] = useState(meta.nome)
  const [unidade, setUnidade] = useState<TipoDeIndicador>(meta.tipo)
  const [valor, setValor] = useState(textoDoAlvo(meta))
  const [observacao, setObservacao] = useState(meta.observacaoDaMeta ?? '')
  const [erro, setErro] = useState<string | null>(null)
  // A escala do campo: a escolhida (manual) ou a do indicador.
  const tipo: TipoDeIndicador = manual ? unidade : meta.tipo
  // A unidade só troca ANTES do lançamento (a API dá 409 depois): o
  // resultado lançado está na escala antiga.
  const unidadeTravada =
    meta.realizadoEmNumero !== null || meta.realizadoEmDinheiro !== null

  return (
    <form
      className="nova-meta"
      onSubmit={(e) => {
        e.preventDefault()
        setErro(null)
        const alvo = alvoDigitado(tipo, valor)
        if ('erro' in alvo) {
          setErro(alvo.erro)
          return
        }
        aoSalvar({
          indicador: meta.indicador,
          nome: manual ? nome.trim() : '',
          ...(manual ? { unidade } : {}),
          ...alvo,
          ...(podeValores ? { observacaoDaMeta: observacao.trim() === '' ? null : observacao.trim() } : {}),
        })
      }}
    >
      {manual ? (
        <label className="campo">
          Nome da meta
          <input
            value={nome}
            onChange={(e) => setNome(e.target.value)}
            maxLength={60}
            required
          />
        </label>
      ) : null}
      {manual ? (
        <CampoDaUnidade
          unidade={unidade}
          podeValores={podeValores}
          travada={unidadeTravada}
          aoMudar={(u) => {
            setUnidade(u)
            setValor('')
          }}
        />
      ) : null}
      <label className="campo">
        Meta <small>{rotuloDaEscala(tipo)}</small>
        <input
          value={valor}
          onChange={(e) => setValor(e.target.value)}
          type="text"
          inputMode={tipo === 'valor' ? 'decimal' : 'numeric'}
          className="num"
          required
        />
      </label>
      {podeValores ? <CampoDaObservacao valor={observacao} aoMudar={setObservacao} /> : null}
      {erro === null ? null : (
        <p className="campo erro" role="alert">
          {erro}
        </p>
      )}
      <div className="acoes-de-tela">
        <button type="submit" className="btn" disabled={salvando}>
          Salvar
        </button>
        <button type="button" className="link" onClick={aoCancelar} disabled={salvando}>
          Cancelar
        </button>
      </div>
    </form>
  )
}

/** O alvo atual no texto do campo, para reabrir a edição. */
function textoDoAlvo(meta: MetaDePessoa): string {
  if (meta.tipo === 'valor') {
    return meta.metaEmDinheiro === null ? '' : textoDeCentavos(BigInt(meta.metaEmDinheiro))
  }
  return String(meta.metaEmNumero ?? '')
}

/**
 * A UNIDADE DA META MANUAL (0126): quantidade, reais ou percentual. Reais só
 * aparece com `valores` — quem escolhe o alvo em R$ lê o valor no percentual,
 * e a API recusa (403, achado F3).
 */
export function CampoDaUnidade({
  unidade,
  podeValores,
  travada = false,
  aoMudar,
}: {
  unidade: TipoDeIndicador
  podeValores: boolean
  travada?: boolean
  aoMudar: (u: TipoDeIndicador) => void
}) {
  return (
    <label className="campo">
      Unidade
      <select
        value={unidade}
        onChange={(e) => aoMudar(e.target.value as TipoDeIndicador)}
        disabled={travada}
      >
        <option value="qtd">Quantidade</option>
        {podeValores || unidade === 'valor' ? <option value="valor">Valor (R$)</option> : null}
        <option value="pct">Percentual</option>
      </select>
      {travada ? (
        <small className="muted">Já há resultado lançado — limpe-o para trocar a unidade.</small>
      ) : null}
    </label>
  )
}

/**
 * A **"Observação / premiação"** — opcional, até 280, com o contador. Só é
 * oferecida a quem tem `valores`: premiação é remuneração, e a API a redige
 * (e recusa a escrita, 403) para quem não tem.
 */
export function CampoDaObservacao({ valor, aoMudar }: { valor: string; aoMudar: (v: string) => void }) {
  return (
    <label className="campo">
      Observação / premiação <small className="muted">(opcional)</small>
      <textarea
        value={valor}
        onChange={(e) => aoMudar(e.target.value)}
        maxLength={MAX_OBSERVACAO_DA_META}
        rows={2}
        placeholder="Ex.: premiação se a meta for atingida"
      />
      <small className="muted num" aria-live="polite">
        {valor.length}/{MAX_OBSERVACAO_DA_META}
      </small>
    </label>
  )
}

/**
 * O campo de resultado da meta manual. **Vazio LIMPA o lançamento.**
 *
 * Zero é um resultado declarado como zero, e vazio é "ainda não lancei" — os
 * dois não são a mesma coisa, e é por isso que o corpo manda `null` e não `0`.
 * Medido no protótipo: `realizado: 0` devolve `0`, `realizado: ''` devolve
 * `null`. Na manual em reais o campo é dinheiro (0126), lido por
 * `centavosDoTexto`.
 */
function LancarResultado({
  meta,
  aoLancar,
  salvando,
}: {
  meta: MetaDePessoa
  aoLancar: (corpo: CorpoDoRealizado) => void
  salvando: boolean
}) {
  const [erro, setErro] = useState<string | null>(null)
  const atual =
    meta.tipo === 'valor'
      ? meta.realizadoEmDinheiro === null
        ? ''
        : textoDeCentavos(BigInt(meta.realizadoEmDinheiro))
      : meta.realizadoEmNumero === null
        ? ''
        : String(meta.realizadoEmNumero)
  return (
    <form
      className="meta-de-pessoa-lancar"
      onSubmit={(e) => {
        e.preventDefault()
        setErro(null)
        const campo = new FormData(e.currentTarget).get('resultado')
        const corpo = realizadoDigitado(meta.tipo, String(campo ?? ''))
        if ('erro' in corpo) {
          setErro(corpo.erro)
          return
        }
        aoLancar(corpo)
      }}
    >
      <label className="campo">
        <span className="rotulo-curto">Realizado {meta.tipo === 'qtd' ? '' : rotuloDaEscala(meta.tipo)}</span>
        <input
          name="resultado"
          type="text"
          inputMode={meta.tipo === 'valor' ? 'decimal' : 'numeric'}
          className="num"
          defaultValue={atual}
          placeholder="—"
          aria-label="Resultado realizado"
        />
      </label>
      <button type="submit" className="link" disabled={salvando}>
        Salvar
      </button>
      {erro === null ? null : (
        <p className="campo erro" role="alert">
          {erro}
        </p>
      )}
    </form>
  )
}

/**
 * O texto de um dos dois lados, na escala do indicador.
 *
 * `null` é `—` nos três casos — sem dado, sem lançamento, e redigido por falta
 * de `valores`. Quem distingue o terceiro é `dinheiroOculto`, no corpo do
 * componente, e só para o RÓTULO: o número continua sendo `—`.
 */
function textoDaMeta(meta: MetaDePessoa, lado: 'meta' | 'realizado'): string {
  if (meta.tipo === 'valor') {
    const bruto = lado === 'meta' ? meta.metaEmDinheiro : meta.realizadoEmDinheiro
    const v = centavos(bruto)
    return v === null ? '—' : formatarDinheiro(v)
  }
  const n = lado === 'meta' ? meta.metaEmNumero : meta.realizadoEmNumero
  if (n === null) return '—'
  return meta.tipo === 'pct' ? `${n}%` : String(n)
}

type Faixa = 'sem-dado' | 'baixo' | 'meio' | 'ok'

/**
 * As três faixas do protótipo: `>= 100` ok, `>= 70` meio, o resto baixo.
 *
 * É classificação de APRESENTAÇÃO sobre um percentual que o servidor calculou
 * — não é conta. A cor sai dos tokens, nunca de um hex escrito aqui.
 */
function faixaDoAtingimento(percentual: number | null): Faixa {
  if (percentual === null) return 'sem-dado'
  if (percentual >= 100) return 'ok'
  if (percentual >= 70) return 'meio'
  return 'baixo'
}

/**
 * As pílulas da casa — `bom`, `dourado`, `alerta` — e nenhuma classe nova de
 * cor. `sem-dado` fica com a pílula neutra: `—` já diz o que há a dizer.
 */
const classeDaPilula = (f: Faixa): string =>
  f === 'ok' ? 'bom' : f === 'meio' ? 'dourado' : f === 'baixo' ? 'alerta' : ''
