'use client'

import { MAXIMO_DE_ITENS_NO_USO, type ItemNaLista, type TPacienteEncontrado } from '@fir/contracts'
import { type CodigoLido, gtinCanonico } from '@fir/domain'
import { useEffect, useId, useRef, useState } from 'react'
import { chamar, ErroDaApi } from '@/lib/api'
import { centavosDoTexto } from '@/lib/dinheiro-digitado'
import { milesimosDoTexto } from '@/lib/quantidade'
import { SeletorDePaciente } from '../seletor-de-paciente'
import { CapturaDeCodigo } from './captura-de-codigo'
import {
  etiquetaDeOutraClinica,
  FRASE_DE_OUTRA_CLINICA,
  gtinParaExibir,
  itemDoCodigo,
} from './item-do-codigo'

/**
 * `movEstoque` pela tela — entrada e saída.
 *
 * **A SAÍDA tem quatro tipos, e a tela obriga a escolher um**: uso em
 * paciente, descarte, uso interno e ajuste. "Baixa" sozinha esconde qual dos
 * três, e é o termo proibido do `CONTEXT.md`.
 *
 * **A unidade é escolhida entre as DECLARADAS no cadastro** — nunca digitada.
 * Uma unidade que o item não declarou é 422 no servidor (regra 10), e oferecer
 * um campo de texto aqui seria convidar o erro que o servidor vai recusar.
 *
 * **O USO EM PACIENTE aceita vários itens** (ADR 2026-12-13, pedido da
 * clínica): a paciente, a data e a observação uma vez, e "+ item" para cada
 * produto aplicado no mesmo atendimento. Tudo vai num registro só, e o
 * servidor grava todos ou nenhum.
 */

type Sub = 'entrada' | 'saida'
export type TipoDeSaida = 'consumo' | 'descarte' | 'interno' | 'ajuste'

const ROTULO_DA_SAIDA: Record<TipoDeSaida, string> = {
  consumo: 'Uso em paciente',
  descarte: 'Descarte',
  interno: 'Uso interno ou cortesia',
  ajuste: 'Ajuste de estoque',
}

const MOTIVOS_DE_DESCARTE = ['Vencido', 'Avaria ou quebra', 'Sobra de frasco aberto', 'Outro']

/** Uma linha a mais do uso em paciente: o item, a quantidade e a unidade dele. */
type LinhaDoUso = { chave: number; itemId: string; quantidade: string; unidade: string; lote: string }

/**
 * As unidades que o item DECLAROU, e só elas. A `medida` sempre; a de compra
 * na entrada (a nota vem em caixas); a de uso na saída (a dose vem em mg).
 */
function unidadesDoItem(item: ItemNaLista | null, sub: Sub): string[] {
  if (item === null) return []
  return [
    item.medida,
    ...(sub === 'entrada' && item.compra !== null ? [item.compra.unidade] : []),
    ...(sub === 'saida' && item.uso !== null ? [item.uso.unidade] : []),
  ]
}

const unidadeValida = (unidades: string[], escolhida: string): string =>
  unidades.includes(escolhida) ? escolhida : (unidades[0] ?? '')

export function FormularioDeMovimento({
  sub,
  itens,
  itemInicial,
  loteInicial,
  tipoInicial,
  loteDoFabricante,
  hoje,
  podeGerir,
  aoFechar,
  aoSalvar,
  aoLigar,
}: {
  sub: Sub
  itens: ItemNaLista[]
  itemInicial: ItemNaLista | null
  loteInicial: string | null
  /** O tipo de saída já escolhido no leitor do topo (Uso em paciente, Descarte). */
  tipoInicial?: TipoDeSaida
  /**
   * O lote IMPRESSO na caixa, lido do DataMatrix. O nosso lote é a validade
   * (é por ela que o FIFO anda); o texto do fabricante vai para a observação,
   * como no protótipo (`emo` = "lote …"), para a rastreabilidade não se perder.
   */
  loteDoFabricante: string
  hoje: string
  podeGerir: boolean
  aoFechar: () => void
  aoSalvar: (recado: string) => void
  /** O item com o código recém-ligado pela leitura, para a lista trocar em memória. */
  aoLigar: (item: ItemNaLista) => void
}) {
  const idDoItem = useId()
  const formulario = useRef<HTMLFormElement>(null)
  // Aberto pelo leitor do topo ou pela linha do item, o formulário nasce
  // acima da lista e abaixo dos botões — em 390 px, fora da vista. Rolar até
  // ele é o `focoForm` do protótipo.
  useEffect(() => {
    formulario.current?.scrollIntoView({ block: 'start' })
  }, [])
  const [itemId, setItemId] = useState(itemInicial?.id ?? '')
  const [tipo, setTipo] = useState<TipoDeSaida>(tipoInicial ?? 'consumo')
  const [quantidade, setQuantidade] = useState('')
  const [unidade, setUnidade] = useState('')
  const [dia, setDia] = useState(hoje)
  const [lote, setLote] = useState(loteInicial ?? '')
  const [custo, setCusto] = useState('')
  const [motivo, setMotivo] = useState('Vencido')
  const [sentido, setSentido] = useState<'faltou' | 'sobrou'>('faltou')
  const [paciente, setPaciente] = useState<TPacienteEncontrado | null>(null)
  const [obs, setObs] = useState(loteDoFabricante === '' ? '' : `lote ${loteDoFabricante}`)
  const [erro, setErro] = useState<string | null>(null)
  const [salvando, setSalvando] = useState(false)
  /** Os itens além do primeiro, só no uso em paciente. */
  const [outras, setOutras] = useState<LinhaDoUso[]>([])
  const proximaChave = useRef(1)
  const [lendo, setLendo] = useState(false)
  const [leitura, setLeitura] = useState<string | null>(null)
  /** O código da caixa lido que ainda não é de nenhum item: ligar ao Item escolhido. */
  const [semItem, setSemItem] = useState<{ gtin: string; validade: string | null } | null>(null)

  /**
   * O que a leitura ao lado do Item faz (`emler` no protótipo): escolhe o item
   * e traz a validade lida para o lote. Código da caixa ainda não ligado não
   * vira item novo — a pessoa escolhe o item na lista e liga o código a ele.
   */
  function aoLerCodigo(c: CodigoLido): void {
    setLendo(false)
    setSemItem(null)
    const achado = itemDoCodigo(itens, c)
    const validade = c.tipo === 'medicamento' ? c.validade : null
    if (achado !== null) {
      setItemId(achado.id)
      setUnidade('')
      setLote(validade ?? '')
      if (c.tipo === 'medicamento' && c.lote !== '' && obs.trim() === '') setObs(`lote ${c.lote}`)
      setLeitura(
        `Item: ${achado.nome}` +
          (validade === null ? '' : ` · validade lida: ${mesAno(validade)}`) +
          (c.tipo === 'medicamento' && c.lote !== '' ? ` · lote ${c.lote}` : ''),
      )
      return
    }
    if (c.tipo === 'medicamento' || c.tipo === 'barras') {
      setSemItem({ gtin: gtinCanonico(c.gtin), validade })
      setLeitura(
        `O código ${gtinParaExibir(gtinCanonico(c.gtin))} ainda não está ligado a um item. ` +
          'Escolha o item acima e toque em “Ligar código”: nas próximas leituras a ferramenta reconhece sozinha.',
      )
      return
    }
    setLeitura(
      etiquetaDeOutraClinica(itens, c)
        ? FRASE_DE_OUTRA_CLINICA
        : c.tipo === 'etiqueta'
        ? 'Esta etiqueta não é de um item ativo do estoque.'
        : 'Este código não é de um item do estoque.',
    )
  }

  async function ligarLido(): Promise<void> {
    if (semItem === null || itemId === '') return
    setErro(null)
    try {
      const r = await chamar<ItemNaLista>(`v1/estoque/${itemId}/codigo`, {
        method: 'POST',
        body: JSON.stringify({ gtin: semItem.gtin }),
      })
      aoLigar(r)
      if (semItem.validade !== null) setLote(semItem.validade)
      setSemItem(null)
      setLeitura(`Código ligado a “${r.nome}”. Nas próximas leituras a ferramenta reconhece sozinha.`)
    } catch (e) {
      setErro(e instanceof ErroDaApi ? e.message : 'Não consegui falar com o servidor.')
    }
  }

  const item = itens.find((i) => i.id === itemId) ?? null
  const unidades = unidadesDoItem(item, sub)
  const unidadeEscolhida = unidadeValida(unidades, unidade)
  const usoEmPaciente = sub === 'saida' && tipo === 'consumo'
  const podeIncluir = outras.length + 1 < MAXIMO_DE_ITENS_NO_USO

  function incluirLinha(): void {
    setOutras((ls) => [
      ...ls,
      { chave: proximaChave.current++, itemId: '', quantidade: '', unidade: '', lote: '' },
    ])
  }
  function mudarLinha(chave: number, mudanca: Partial<Omit<LinhaDoUso, 'chave'>>): void {
    setOutras((ls) => ls.map((l) => (l.chave === chave ? { ...l, ...mudanca } : l)))
  }
  function removerLinha(chave: number): void {
    setOutras((ls) => ls.filter((l) => l.chave !== chave))
  }

  /** O uso em paciente, com o primeiro item e os de "+ item", num registro só. */
  async function enviarUso(primeira: Record<string, unknown>): Promise<void> {
    const linhas: Record<string, unknown>[] = [primeira]
    for (const [n, l] of outras.entries()) {
      const doItem = itens.find((i) => i.id === l.itemId) ?? null
      if (doItem === null) {
        setErro(`Escolha o item ${n + 2}, ou remova a linha.`)
        return
      }
      const q = milesimosDoTexto(l.quantidade)
      if (q === null || q <= 0n) {
        setErro(`Informe a quantidade de ${doItem.nome}, maior que zero.`)
        return
      }
      linhas.push({
        itemId: doItem.id,
        quantidade: q.toString(),
        unidade: unidadeValida(unidadesDoItem(doItem, sub), l.unidade),
        ...(doItem.controlaValidade && l.lote !== '' ? { lote: l.lote } : {}),
      })
    }
    setSalvando(true)
    try {
      const r = await chamar<{ movimentos: { tipo: string; quantidade: { texto: string } }[] }>(
        'v1/estoque/movimentos/uso',
        {
          method: 'POST',
          body: JSON.stringify({ dia, pacienteId: paciente?.id, obs: obs.trim(), itens: linhas }),
        },
      )
      // Só os consumos na frase; a sobra descartada (regra 15) vira o aviso do
      // fim, senão a pessoa vê o estoque cair mais do que a dose e não entende.
      // O texto vem assinado (é saída); na frase "Registrado: …" o sinal sobra.
      const consumos = r.movimentos
        .filter((m) => m.tipo === 'consumo')
        .map((m) => m.quantidade.texto.replace(/(^|· )-/g, '$1'))
      const descartou = r.movimentos.some((m) => m.tipo === 'descarte')
      aoSalvar(
        `Registrado: ${consumos.join(' e ')}` +
          (descartou ? ' (a sobra do frasco aberto foi descartada).' : '.'),
      )
    } catch (e) {
      setErro(e instanceof ErroDaApi ? e.message : 'Não consegui falar com o servidor.')
    } finally {
      setSalvando(false)
    }
  }

  async function enviar(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    setErro(null)
    if (item === null) {
      setErro('Escolha o item.')
      return
    }
    const q = milesimosDoTexto(quantidade)
    if (q === null || q <= 0n) {
      setErro('Informe a quantidade, maior que zero.')
      return
    }
    if (sub === 'saida' && tipo === 'consumo' && paciente === null) {
      // "Uso interno ou cortesia" é o tipo `interno`, que existe justamente
      // para a saída sem paciente — então um consumo sem paciente é lançamento
      // no tipo errado, não um caso de uso.
      setErro('Escolha a paciente, ou lance como uso interno.')
      return
    }

    const base = {
      itemId: item.id,
      quantidade: q.toString(),
      unidade: unidadeEscolhida,
      dia,
      obs: obs.trim(),
      ...(item.controlaValidade && lote !== '' ? { lote } : {}),
    }

    if (usoEmPaciente) {
      const { dia: _dia, obs: _obs, ...primeira } = base
      await enviarUso(primeira)
      return
    }

    let corpo: Record<string, unknown>
    if (sub === 'entrada') {
      const c = custo.trim() === '' ? null : centavosDoTexto(custo)
      if (custo.trim() !== '' && c === null) {
        setErro('O custo está num formato que eu não reconheço. Use 450,00.')
        return
      }
      corpo = { ...base, tipo: 'entrada', ...(c === null ? {} : { custo: c.toString() }) }
    } else if (tipo === 'ajuste') {
      corpo = { ...base, tipo: 'ajuste', sentido, motivo: motivo.trim() }
    } else {
      corpo = { ...base, tipo, motivo: motivo.trim() }
    }

    setSalvando(true)
    try {
      const r = await chamar<{ movimentos: { quantidade: { texto: string } }[] }>(
        'v1/estoque/movimentos',
        { method: 'POST', body: JSON.stringify(corpo) },
      )
      // DOIS movimentos quando o frasco aberto não aproveita a sobra (regra
      // 15): a confirmação diz os dois, senão a pessoa vê o estoque cair mais
      // do que a dose que ela lançou e não entende.
      aoSalvar(
        r.movimentos.length > 1
          ? `Registrado: ${r.movimentos.map((m) => m.quantidade.texto).join(' e ')} (a sobra do frasco foi descartada).`
          : `Registrado: ${r.movimentos[0]?.quantidade.texto ?? ''}.`,
      )
    } catch (e) {
      setErro(e instanceof ErroDaApi ? e.message : 'Não consegui falar com o servidor.')
    } finally {
      setSalvando(false)
    }
  }

  return (
    <form ref={formulario} className="cartao" onSubmit={enviar} style={{ display: 'grid', gap: 12 }}>
      <h3>{sub === 'entrada' ? 'Registrar entrada' : 'Registrar saída'}</h3>

      <div className="campo">
        <span className="rotulo-com-acao">
          <label htmlFor={idDoItem}>Item</label>
          <button type="button" className="link" onClick={() => setLendo(true)}>
            Ler código
          </button>
        </span>
        <select
          id={idDoItem}
          value={itemId}
          onChange={(e) => setItemId(e.target.value)}
          required
        >
          <option value="">Selecione</option>
          {itens.map((i) => (
            <option key={i.id} value={i.id}>
              {i.nome}
            </option>
          ))}
        </select>
        {leitura === null ? null : (
          <small role="status" className="num">
            {leitura}
          </small>
        )}
        {semItem === null ? null : (
          <span className="botoes">
            <button
              type="button"
              className="btn ghost"
              disabled={itemId === ''}
              onClick={() => void ligarLido()}
            >
              Ligar código
            </button>
          </span>
        )}
      </div>
      {lendo ? (
        <CapturaDeCodigo
          titulo={sub === 'entrada' ? 'Ler código · entrada' : 'Ler código · saída'}
          aoLer={aoLerCodigo}
          aoFechar={() => setLendo(false)}
        />
      ) : null}

      {sub === 'saida' ? (
        <div className="chips" role="group" aria-label="Tipo de saída">
          {(Object.keys(ROTULO_DA_SAIDA) as TipoDeSaida[])
            // O AJUSTE é da gestão: ele reescreve o saldo, e a regra 13 exige
            // motivo e `estoque.gerir`. O servidor recusa de novo.
            .filter((t) => t !== 'ajuste' || podeGerir)
            .map((t) => (
              <button key={t} type="button" aria-pressed={tipo === t} onClick={() => setTipo(t)}>
                {ROTULO_DA_SAIDA[t]}
              </button>
            ))}
        </div>
      ) : null}

      <div className="par">
        <label className="campo">
          Quantidade
          <input
            type="text"
            inputMode="decimal"
            required
            value={quantidade}
            onChange={(e) => setQuantidade(e.target.value)}
          />
        </label>
        <label className="campo">
          Unidade
          <select
            value={unidadeEscolhida}
            onChange={(e) => setUnidade(e.target.value)}
            disabled={unidades.length <= 1}
          >
            {unidades.map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </select>
          <small>Só as unidades que este item declarou no cadastro.</small>
        </label>
      </div>

      {/* No uso em paciente, a data é do registro todo e vai junto da paciente,
          depois dos itens; a validade é do item 1 e fica colada nele. */}
      {usoEmPaciente ? (
        item?.controlaValidade === true ? (
          <label className="campo">
            Validade (lote)
            <input type="date" value={lote} onChange={(e) => setLote(e.target.value)} />
            <small>Vazio = o que vence primeiro.</small>
          </label>
        ) : null
      ) : (
        <div className="par">
        <label className="campo">
          Data
          <input
            type="date"
            max={hoje}
            required
            value={dia}
            onChange={(e) => setDia(e.target.value)}
          />
        </label>
        {item?.controlaValidade === true ? (
          <label className="campo">
            Validade (lote)
            <input type="date" value={lote} onChange={(e) => setLote(e.target.value)} />
            <small>
              {sub === 'entrada'
                ? 'Obrigatória na entrada: o FIFO não adivinha a validade do que chegou.'
                : 'Vazio = o que vence primeiro.'}
            </small>
          </label>
        ) : (
          <div />
        )}
        </div>

      )}
      {sub === 'entrada' && podeGerir ? (
        <label className="campo">
          Custo por {item?.medida ?? 'unidade'} (R$)
          <input
            type="text"
            inputMode="decimal"
            value={custo}
            onChange={(e) => setCusto(e.target.value)}
          />
        </label>
      ) : null}

      {usoEmPaciente
        ? outras.map((l, n) => {
            const doItem = itens.find((i) => i.id === l.itemId) ?? null
            const us = unidadesDoItem(doItem, sub)
            return (
              <fieldset key={l.chave} className="linha-do-uso">
                <legend>Item {n + 2}</legend>
                <label className="campo">
                  Item
                  <select
                    value={l.itemId}
                    onChange={(e) => mudarLinha(l.chave, { itemId: e.target.value, unidade: '', lote: '' })}
                  >
                    <option value="">Selecione</option>
                    {itens.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.nome}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="par">
                  <label className="campo">
                    Quantidade
                    <input
                      type="text"
                      inputMode="decimal"
                      value={l.quantidade}
                      onChange={(e) => mudarLinha(l.chave, { quantidade: e.target.value })}
                    />
                  </label>
                  <label className="campo">
                    Unidade
                    <select
                      value={unidadeValida(us, l.unidade)}
                      onChange={(e) => mudarLinha(l.chave, { unidade: e.target.value })}
                      disabled={us.length <= 1}
                    >
                      {us.map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {doItem?.controlaValidade === true ? (
                  <label className="campo">
                    Validade (lote)
                    <input
                      type="date"
                      value={l.lote}
                      onChange={(e) => mudarLinha(l.chave, { lote: e.target.value })}
                    />
                    <small>Vazio = o que vence primeiro.</small>
                  </label>
                ) : null}
                <span className="botoes">
                  <button type="button" className="link" onClick={() => removerLinha(l.chave)}>
                    Remover item {n + 2}
                  </button>
                </span>
              </fieldset>
            )
          })
        : null}

      {usoEmPaciente && podeIncluir ? (
        <span className="botoes">
          <button type="button" className="btn ghost" onClick={incluirLinha}>
            + item
          </button>
        </span>
      ) : null}

      {usoEmPaciente ? (
        <>
          <label className="campo">
            Data
            <input type="date" max={hoje} required value={dia} onChange={(e) => setDia(e.target.value)} />
          </label>
          <SeletorDePaciente escolhido={paciente} aoEscolher={setPaciente} />
        </>
      ) : null}

      {sub === 'saida' && tipo === 'descarte' ? (
        <label className="campo">
          Motivo
          <select value={motivo} onChange={(e) => setMotivo(e.target.value)}>
            {MOTIVOS_DE_DESCARTE.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {sub === 'saida' && (tipo === 'interno' || tipo === 'ajuste') ? (
        <>
          {tipo === 'ajuste' ? (
            <div className="chips" role="group" aria-label="Sentido do ajuste">
              <button
                type="button"
                aria-pressed={sentido === 'faltou'}
                onClick={() => setSentido('faltou')}
              >
                Faltou no estoque
              </button>
              <button
                type="button"
                aria-pressed={sentido === 'sobrou'}
                onClick={() => setSentido('sobrou')}
              >
                Sobrou no estoque
              </button>
            </div>
          ) : null}
          <label className="campo">
            Motivo
            <input
              type="text"
              maxLength={40}
              required
              value={motivo}
              onChange={(e) => setMotivo(e.target.value)}
              placeholder={tipo === 'ajuste' ? 'Ex.: erro de lançamento' : 'Ex.: amostra'}
            />
            <small>Obrigatório: sem ele, a diferença da análise deixa de ser explicável.</small>
          </label>
        </>
      ) : null}

      <label className="campo">
        Observação
        <input
          type="text"
          maxLength={120}
          value={obs}
          onChange={(e) => setObs(e.target.value)}
        />
      </label>

      {erro !== null ? (
        <p className="erro" role="alert">
          {erro}
        </p>
      ) : null}

      <div className="botoes">
        <button type="submit" className="btn" disabled={salvando}>
          {salvando ? 'Registrando…' : 'Registrar'}
        </button>
        <button type="button" className="btn ghost" onClick={aoFechar}>
          Cancelar
        </button>
      </div>
    </form>
  )
}

/** `aaaa-mm-dd` → `mm/aaaa`. A validade se lê por mês, como no frasco. */
const mesAno = (dia: string): string => `${dia.slice(5, 7)}/${dia.slice(0, 4)}`
