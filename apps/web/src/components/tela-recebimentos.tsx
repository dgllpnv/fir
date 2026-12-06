'use client'

import type {
  ListaDeRecebimentos,
  PercentualDaMeta,
  RecebimentoNaLista,
  SaldoDoPaciente,
  TPacienteEncontrado,
} from '@fir/contracts'
import { formatarDinheiro } from '@fir/ui'
import Link from 'next/link'
import { useMemo, useState } from 'react'
import { ehPagamento } from '@fir/domain'
import { chamar, ErroDaApi } from '@/lib/api'
import { postarComConfirmacao } from '@/lib/dialogo-de-confirmacao'
import { consultaEmTexto, useDados } from '@/lib/dados'
import { centavos, larguraDaBarra } from '@/lib/financeiro'
import { centavosDoTexto, textoDeCentavos } from '@/lib/dinheiro-digitado'
import {
  corpoDaForma,
  corpoDaFormaEmTexto,
  estadoInicialDasFormas,
  partesAcimaDaDivida,
  resumoDasPartes,
  tetoEfetivo,
} from '@/lib/partes-do-pagamento'
import { diaCurto, diaEmTexto, somarDiasNaTela } from '@/lib/formato'
import { ICONE_ANTERIOR, ICONE_PROXIMO } from '@/lib/icones'
import { CampoDeMotivoDeSuporte, useEhSuporte } from './campo-de-motivo-de-suporte'
import { corpoComMotivo, validarMotivoDeSuporte } from '@/lib/motivo-de-suporte'
import { CampoDeCampanha, useSugestaoDeCampanha } from './campo-de-campanha'
import { Carregando, Erro, Toast, Vazio } from './estados'
import { FormasDePagamento, partesFecham } from './formas-de-pagamento'
import { SeletorDePaciente } from './seletor-de-paciente'

/**
 * **Registrar recebimento — a única porta para dinheiro avulso.**
 *
 * A ordem da tela é a da conversa no balcão, e ela é do protótipo: a meta do
 * mês, a dica, a paciente, **o aviso dos últimos 7 dias**, o saldo em aberto,
 * o que ela está pagando, e só então valor e forma.
 *
 * O aviso dos 7 dias vem do SERVIDOR e aparece **antes** do campo de valor.
 * É a defesa de produto contra a receita lançada duas vezes, e ela só funciona
 * se estiver no caminho — numa aba, ninguém abre.
 */

/** `REFS_RECEB` do protótipo (linha 4917), com o texto dela. */
const REFERENCIAS = [
  {
    k: 'consulta',
    t: 'Consulta ou procedimento',
    d: 'Pagamento de um atendimento que já aconteceu ou acontece hoje.',
    abre: true,
  },
  {
    k: 'sinal',
    t: 'Sinal de consulta',
    d: 'Valor adiantado para reservar a consulta. O restante fica em aberto.',
    abre: true,
  },
  {
    k: 'novo',
    t: 'Orçamento fechado',
    d: 'A paciente fechou o orçamento. Informe o que ela pagou agora.',
    abre: true,
  },
  {
    k: 'programa',
    t: 'Programa em andamento',
    d: 'Parcela de um programa de acompanhamento.',
    abre: false,
  },
  {
    k: 'saldo',
    t: 'Saldo em aberto',
    d: 'Parcela ou quitação de um valor que ficou em aberto.',
    abre: false,
  },
] as const

type Referencia = (typeof REFERENCIAS)[number]['k']

/**
 * O título da lista: "de hoje", ou o dia em `dd/mm` (com o ano quando não é
 * o ano de hoje). `hoje` vem do servidor — o relógio do navegador não decide.
 */
export function tituloDaLista(dia: string, hoje: string): string {
  if (dia === hoje) return 'Recebimentos de hoje'
  return `Recebimentos de ${dia.slice(0, 4) === hoje.slice(0, 4) ? diaCurto(dia) : diaEmTexto(dia)}`
}

/**
 * O dia que a lista passa a mostrar, a partir do que o seletor pediu.
 * Nunca depois de `hoje` (o servidor recusa com 422 de qualquer jeito); um
 * campo apagado ou incompleto mantém o dia atual.
 */
export function diaPedido(pedido: string, atual: string, hoje: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(pedido)) return atual
  return pedido > hoje ? hoje : pedido
}

export function TelaRecebimentos({
  hoje,
  mes,
  podeValores,
  podePacientes,
}: {
  hoje: string
  mes: string
  /** Só decide se a pergunta de duplicidade (D-21) mostra o valor digitado. */
  podeValores: boolean
  /** Decide se a campanha é SUGERIDA ao escolher a paciente (L-A3-11). */
  podePacientes: boolean
}) {
  const [paciente, setPaciente] = useState<TPacienteEncontrado | null>(null)
  const [ref, setRef] = useState<Referencia | ''>('')
  const [valor, setValor] = useState('')
  // Uma forma (como sempre) ou várias partes: `forma` OU `partes` no corpo, nunca as duas.
  const [formas, setFormas] = useState(() => estadoInicialDasFormas())
  const [em, setEm] = useState(hoje)
  const [aberto, setAberto] = useState('')
  const [obs, setObs] = useState('')
  const [campanhaId, setCampanhaId] = useState('')
  // Qual dívida o "Saldo em aberto" abate: '' = a primeira que deve; 'geral' = fora de programa.
  const [dividaEscolhida, setDividaEscolhida] = useState('')
  const sugestao = useSugestaoDeCampanha(podePacientes, setCampanhaId)
  const [salvando, setSalvando] = useState(false)
  const [erroDoForm, setErroDoForm] = useState<string | null>(null)
  const [recado, setRecado] = useState<string | null>(null)

  /**
   * **Gerado ao ABRIR o formulário, nunca ao enviar.**
   *
   * Gerado no envio, o duplo toque de uma conexão de balcão lenta produz dois
   * ids e o índice `recebimento_por_requisicao` não serve para nada — o
   * servidor veria duas requisições diferentes e criaria dois recebimentos.
   * Aqui ele é estável enquanto o formulário está aberto, e `troca` o renova
   * depois de cada lançamento: o próximo recebimento é outro dinheiro.
   */
  const [troca, setTroca] = useState(0)
  const requisicaoId = useMemo(() => crypto.randomUUID(), [troca])

  const meta = useDados<PercentualDaMeta>(`v1/metas/${mes}/percentual`)
  // O dia da LISTA (pedido da cliente, ADR 2026-12-06): um dia só, nunca um
  // período — período é o Relatório 8, que exige `finmes`.
  const [diaVisto, setDiaVisto] = useState(hoje)
  const doDia = useDados<ListaDeRecebimentos>(`v1/recebimentos${consultaEmTexto({ dia: diaVisto })}`)
  const recentes = useDados<ListaDeRecebimentos>(
    paciente === null
      ? null
      : `v1/recebimentos${consultaEmTexto({ pacienteId: paciente.id, ultimosDias: 7 })}`,
  )
  const saldo = useDados<SaldoDoPaciente>(
    paciente === null ? null : `v1/pacientes/${paciente.id}/saldo`,
  )

  const escolhida = REFERENCIAS.find((r) => r.k === ref)

  // As dívidas da paciente: cada programa em aberto e o grupo geral. Só as que devem.
  const todasAsDividas = (saldo.dados?.grupos ?? []).filter((g) => g.devendo)
  const dividasDeProgramas = todasAsDividas.filter((g) => g.programaId !== null)
  // "Programa em andamento" é o atalho de "Saldo em aberto" só para as dívidas de programa.
  const dividas = ref === 'programa' ? dividasDeProgramas : todasAsDividas
  const dividaPadrao = dividas[0] === undefined ? '' : (dividas[0].programaId ?? 'geral')
  const dividaAtual = dividaEscolhida === '' ? dividaPadrao : dividaEscolhida

  /**
   * O TETO do valor em "Saldo em aberto" / "Programa em andamento": o que quita
   * a dívida escolhida. A tela ajusta o campo na hora; o servidor corta de
   * qualquer jeito (quem não tem `valores` não vê o teto, e o corte vale igual).
   */
  const dividaSelecionada = dividas.find((g) => (g.programaId ?? 'geral') === dividaAtual)
  const tetoDaLista: bigint | null =
    (ref === 'saldo' || ref === 'programa') && dividaSelecionada?.saldo != null
      ? centavos(dividaSelecionada.saldo)
      : null
  /**
   * O devido que o SERVIDOR mandou no 409 `PARTES_ACIMA_DA_DIVIDA` (V-1): o saldo
   * da tela estava velho. Vale só para a mesma paciente e a mesma dívida, e só
   * enquanto for menor que o da lista (que é relido junto).
   */
  const chaveDaDivida = `${paciente?.id ?? ''}|${ref}|${dividaAtual}`
  const [tetoDoServidor, setTetoDoServidor] = useState<{ chave: string; valor: bigint } | null>(
    null,
  )
  const teto = tetoEfetivo(
    tetoDaLista,
    tetoDoServidor !== null && tetoDoServidor.chave === chaveDaDivida ? tetoDoServidor.valor : null,
  )

  function ajustarAoTeto(texto: string, limite: bigint | null = teto): string {
    if (limite === null) return texto
    const digitado = centavosDoTexto(texto)
    return digitado !== null && digitado > limite ? textoDeCentavos(limite) : texto
  }

  function limpar(): void {
    setFormas(estadoInicialDasFormas())
    setTetoDoServidor(null)
    setRef('')
    setValor('')
    setAberto('')
    setObs('')
    setEm(hoje)
    setCampanhaId('')
    setDividaEscolhida('')
    // O próximo recebimento da MESMA paciente sugere de novo, sem ler de novo.
    sugestao.controle.recomecar()
    setTroca((n) => n + 1)
  }

  async function registrar(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    setErroDoForm(null)
    if (paciente === null || escolhida === undefined) return

    const ajustado = ajustarAoTeto(valor)
    if (ajustado !== valor) setValor(ajustado)
    const emCentavos = centavosDoTexto(ajustado)
    if (emCentavos === null || emCentavos <= 0n) {
      setErroDoForm('Informe o valor recebido. Use o formato 1.200,00.')
      return
    }
    const abertoEmCentavos = aberto.trim() === '' ? null : centavosDoTexto(aberto)
    if (aberto.trim() !== '' && abertoEmCentavos === null) {
      setErroDoForm('O valor em aberto está num formato que não reconheço.')
      return
    }

    // O teto vale para o TOTAL: as partes se conferem contra o valor já ajustado.
    const partes = corpoDaForma(emCentavos, formas)
    if (partes.tipo === 'erro') {
      setErroDoForm(partes.mensagem)
      return
    }

    setSalvando(true)
    try {
      // O MESMO `requisicaoId` no reenvio confirmado: é o mesmo dinheiro que
      // a pessoa está lançando, e o duplo toque continua idempotente.
      const gravado = await postarComConfirmacao<{ valor?: string | null }>(
        'v1/recebimentos',
        {
          requisicaoId,
          pacienteId: paciente.id,
          valor: emCentavos.toString(),
          ...corpoDaFormaEmTexto(partes.corpo),
          em,
          obs: obs.trim(),
          // O servidor só checa "acima da dívida" em `saldo`; o atalho do programa vai por ele.
          ref: escolhida.k === 'programa' ? 'saldo' : escolhida.k,
          ...((escolhida.k === 'saldo' || escolhida.k === 'programa') &&
          dividaAtual !== '' &&
          dividaAtual !== 'geral'
            ? { programaId: dividaAtual }
            : {}),
          ...(campanhaId === '' ? {} : { campanhaId }),
          ...(escolhida.abre && abertoEmCentavos !== null
            ? { valorAberto: abertoEmCentavos.toString() }
            : {}),
        },
        { dia: em, hoje, valor: emCentavos, podeVerValores: podeValores },
      )
      // Acima da dívida o servidor registra só o que quita; a tela diz isso em vez de calar.
      const registrado =
        typeof gravado?.valor === 'string' && /^\d+$/.test(gravado.valor) ? BigInt(gravado.valor) : null
      // A lista fica no dia que a pessoa escolheu ver: trocar de dia sozinha
      // tira da tela o que ela estava conferindo. Se o lançamento é de outro
      // dia, o aviso diz onde ele está.
      const ondeEsta = em === diaVisto ? '' : ` Ele está nos ${tituloDaLista(em, hoje).toLowerCase()}.`
      setRecado(
        (registrado !== null && registrado < emCentavos
          ? `Recebimento registrado: ${formatarDinheiro(registrado)}, o que quitava a dívida. O que passou disso não foi lançado.`
          : 'Recebimento registrado.') + ondeEsta,
      )
      limpar()
      doDia.recarregar()
      meta.recarregar()
      recentes.recarregar()
      saldo.recarregar()
    } catch (erro) {
      // Várias formas acima do devido: o servidor recusa (não escolhe de qual
      // forma cortar). A tela ajusta o TOTAL ao devido e pede nova divisão —
      // nunca reenvia nem redistribui sozinha.
      const acima = partesAcimaDaDivida(erro)
      if (acima !== null) {
        setErroDoForm(acima.mensagem)
        if (acima.devido !== null) {
          const devido = acima.devido
          setTetoDoServidor({ chave: chaveDaDivida, valor: devido })
          setValor((v) => ajustarAoTeto(v, devido))
        }
        saldo.recarregar()
        return
      }
      setErroDoForm(
        erro instanceof ErroDaApi ? erro.message : 'Não consegui falar com o servidor.',
      )
    } finally {
      setSalvando(false)
    }
  }

  return (
    <section>
      <div className="eyebrow">Financeiro</div>
      <div className="titulo">
        <h2>Registrar recebimento</h2>
      </div>

      <BarraDaMeta estado={meta} mes={mes} />

      <p className="nota" style={{ marginBottom: 14 }}>
        Todo dinheiro que a paciente pagou entra por aqui. Atendimento é tarefa; dinheiro é
        recebimento.{' '}
        {/* A cliente procura "outras entradas" no registro de entrada financeira;
            o atalho evita que o aluguel da sala vire recebimento de paciente. */}
        Entrada que não é de paciente (aluguel de sala, farmácia de manipulação)?{' '}
        <Link href="/outras-entradas" className="link">
          Registrar em Outras entradas
        </Link>
      </p>

      <form className="formulario" onSubmit={registrar} style={{ maxWidth: 'none' }}>
        <SeletorDePaciente
          escolhido={paciente}
          aoEscolher={(p) => {
            setPaciente(p)
            // A ÚNICA leitura da sugestão: ao escolher (L-A3-11).
            sugestao.controle.escolherPaciente(p?.id ?? null)
          }}
          destaque
        />

        {/*
          A5 (decisão do dono, 2026-11-09): ANTES da paciente, a tela diz o que
          fazer e já mostra as opções — desabilitadas — para que a recepção veja
          o caminho inteiro. São RÓTULOS estáticos (S-23): nenhuma chamada de
          saldo, programa ou valor acontece antes de haver paciente. Não há
          entrada sem paciente, e o servidor recusa (400) quem tentar.
        */}
        {paciente === null ? (
          <>
            <p className="nota" style={{ margin: 0 }} role="status">
              Escolha o paciente para continuar.
            </p>
            <Referencias escolhida="" desabilitadas aoEscolher={() => undefined} />
          </>
        ) : (
          <>
            <AvisoDeRepeticao estado={recentes} />
            <AvisoDeSaldo estado={saldo} />

            <Referencias
              escolhida={ref}
              aoEscolher={setRef}
              temDividaDePrograma={dividasDeProgramas.length > 0}
            />

            {escolhida === undefined ? null : (
              <>
                {(escolhida.k === 'saldo' || escolhida.k === 'programa') && dividas.length > 0 ? (
                  <label className="campo">
                    Qual dívida a paciente está pagando?
                    <select
                      value={dividaAtual}
                      onChange={(e) => {
                        setDividaEscolhida(e.target.value)
                        const nova = dividas.find((g) => (g.programaId ?? 'geral') === e.target.value)
                        setValor((v) => ajustarAoTeto(v, nova?.saldo == null ? null : centavos(nova.saldo)))
                      }}
                    >
                      {dividas.map((g) => (
                        <option key={g.programaId ?? 'geral'} value={g.programaId ?? 'geral'}>
                          {g.programa ?? 'Valor em aberto fora de programa'}
                          {g.saldo === null ? '' : ` — ${formatarDinheiro(centavos(g.saldo))} em aberto`}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                <div className="par">
                  <label className="campo">
                    Valor recebido (R$)
                    <input
                      inputMode="decimal"
                      value={valor}
                      placeholder="Ex.: 450,00"
                      onChange={(e) => setValor(e.target.value)}
                      onBlur={() => setValor((v) => ajustarAoTeto(v))}
                    />
                    {teto === null ? null : (
                      <small className="muted">
                        Máximo: {formatarDinheiro(teto)}, o que quita esta dívida.
                      </small>
                    )}
                  </label>
                  <FormasDePagamento
                    estado={formas}
                    aoMudar={setFormas}
                    total={centavosDoTexto(ajustarAoTeto(valor))}
                  />
                </div>

                <div className="par">
                  <label className="campo">
                    Data
                    <input
                      type="date"
                      max={hoje}
                      value={em}
                      onChange={(e) => setEm(e.target.value)}
                    />
                  </label>
                  {escolhida.abre ? (
                    <label className="campo">
                      Ficou valor em aberto? (R$) <small>(opcional)</small>
                      <input
                        inputMode="decimal"
                        value={aberto}
                        placeholder="Ex.: 2.000,00"
                        onChange={(e) => setAberto(e.target.value)}
                      />
                    </label>
                  ) : (
                    <div />
                  )}
                </div>

                {/* A sugestão é a do protótipo (L5037): a campanha por onde a
                    paciente chegou, se em andamento. Lida ao escolher a
                    paciente; depois de registrar, `recomecar` a reaplica. */}
                <CampoDeCampanha valor={campanhaId} aoMudar={setCampanhaId} sugestao={sugestao} />

                {/* O raro fica recolhido: `docs/design.md` §1. */}
                <details className="evolucao">
                  <summary>Observação</summary>
                  <label className="campo" style={{ marginTop: 10 }}>
                    <span className="sr-apenas">Observação</span>
                    <input
                      maxLength={200}
                      value={obs}
                      placeholder="Ex.: pagou metade agora, metade no retorno"
                      onChange={(e) => setObs(e.target.value)}
                    />
                  </label>
                </details>

                {erroDoForm === null ? null : (
                  <p className="campo" role="alert">
                    <span className="erro">{erroDoForm}</span>
                  </p>
                )}

                <div className="botoes">
                  <button
                    type="submit"
                    className="btn"
                    disabled={salvando || !partesFecham(formas, centavosDoTexto(ajustarAoTeto(valor)))}
                  >
                    {salvando ? 'Registrando…' : 'Registrar recebimento'}
                  </button>
                  <button type="button" className="btn ghost" onClick={limpar}>
                    Limpar
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </form>

      <div className="grupo" style={{ marginTop: 24 }}>
        <h3 className="num">
          {tituloDaLista(diaVisto, hoje)}
          {doDia.dados === null ? null : (
            <span className="contador">{doDia.dados.itens.length}</span>
          )}
        </h3>

        {/* Um dia só, e nunca depois de hoje. Aritmética de calendário sobre
            o dia civil que o servidor mandou — sem `new Date()` do navegador. */}
        <div
          role="group"
          aria-label="Escolher o dia dos recebimentos"
          style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: 12 }}
        >
          <button
            type="button"
            className="iconbtn"
            aria-label="Dia anterior"
            onClick={() => setDiaVisto((d) => somarDiasNaTela(d, -1))}
          >
            {ICONE_ANTERIOR}
          </button>
          <input
            type="date"
            className="num"
            aria-label="Dia dos recebimentos"
            max={hoje}
            value={diaVisto}
            onChange={(e) => setDiaVisto((d) => diaPedido(e.target.value, d, hoje))}
            style={{ height: 40, minWidth: 0, width: 'auto' }}
          />
          <button
            type="button"
            className="iconbtn"
            aria-label="Próximo dia"
            disabled={diaVisto >= hoje}
            onClick={() => setDiaVisto((d) => diaPedido(somarDiasNaTela(d, 1), d, hoje))}
          >
            {ICONE_PROXIMO}
          </button>
          {diaVisto === hoje ? null : (
            <button type="button" className="btn ghost" onClick={() => setDiaVisto(hoje)}>
              Hoje
            </button>
          )}
        </div>

        {/*
          NÃO existe "Total recebido hoje · Pix R$ 450" aqui, e isso é a regra
          6: o agregado por forma de um dia cujo caixa está aberto É o esperado
          com outra etiqueta. A lista individual fica — é com ela que se acha o
          recebimento que faltou.
        */}
        {doDia.carregando ? (
          <Carregando linhas={3} fino />
        ) : doDia.erro !== null ? (
          <Erro mensagem={doDia.erro} recarregar={doDia.recarregar} />
        ) : doDia.dados === null || doDia.dados.itens.length === 0 ? (
          <Vazio>
            <p style={{ margin: 0, color: 'var(--ink)' }}>
              {diaVisto === hoje
                ? 'Nenhum recebimento registrado hoje.'
                : 'Nenhum recebimento registrado neste dia.'}
            </p>
            <p className="nota" style={{ margin: 0 }}>
              Quando a paciente pagar, escolha o nome dela acima e registre. O caixa do dia compara
              o que foi registrado aqui com o que você contar na gaveta.
            </p>
          </Vazio>
        ) : (
          <div className="linhas">
            {doDia.dados.itens.map((r) => (
              <LinhaDeRecebimento
                key={r.id}
                r={r}
                aoEstornar={async (motivo) => {
                  try {
                    await chamar<void>(`v1/recebimentos/${r.id}`, {
                      method: 'DELETE',
                      ...corpoComMotivo(motivo),
                    })
                    setRecado('Recebimento estornado.')
                    doDia.recarregar()
                    meta.recarregar()
                    recentes.recarregar()
                    saldo.recarregar()
                  } catch (erro) {
                    setRecado(
                      erro instanceof ErroDaApi ? erro.message : 'Não consegui falar com o servidor.',
                    )
                  }
                }}
              />
            ))}
          </div>
        )}
      </div>

      <Toast recado={recado} aoFechar={() => setRecado(null)} />
    </section>
  )
}

/**
 * "O que a paciente está pagando?" — os cinco cartões de `REFS_RECEB`.
 *
 * Um componente só para os dois momentos da tela: antes da paciente, todos
 * desabilitados (A5); depois, só "Programa em andamento", com o texto do
 * protótipo — e não escondido: a opção existe no produto, e sumir com ela é
 * como a recepção passa a procurá-la.
 */
function Referencias({
  escolhida,
  aoEscolher,
  desabilitadas = false,
  temDividaDePrograma = false,
}: {
  escolhida: Referencia | ''
  aoEscolher: (r: Referencia) => void
  desabilitadas?: boolean
  /** A paciente tem programa com valor em aberto: só então "Programa em andamento" abre. */
  temDividaDePrograma?: boolean
}) {
  return (
    <fieldset className="refs" disabled={desabilitadas} aria-disabled={desabilitadas}>
      <legend>O que a paciente está pagando?</legend>
      {REFERENCIAS.map((r) => (
        <button
          key={r.k}
          type="button"
          className="ref"
          aria-pressed={escolhida === r.k}
          disabled={desabilitadas || (r.k === 'programa' && !temDividaDePrograma)}
          onClick={() => aoEscolher(r.k)}
        >
          <b>{r.t}</b>
          <span>
            {r.k === 'programa' && !desabilitadas && !temDividaDePrograma
              ? 'Esta paciente não tem programa com valor em aberto.'
              : r.d}
          </span>
        </button>
      ))}
    </fieldset>
  )
}

/**
 * A meta do mês: barra e percentual.
 *
 * **O percentual vem do servidor.** A barra recebe o número pronto, nunca a
 * divisão — e o valor da meta sai `null` para quem não tem `valores`, sem um
 * `if` aqui: o servidor já apagou o campo.
 */
function BarraDaMeta({
  estado,
  mes,
}: {
  estado: ReturnType<typeof useDados<PercentualDaMeta>>
  mes: string
}) {
  const m = estado.dados
  if (m === null || m.percentual === null) return null
  return (
    <div className="meta-do-mes">
      <div className="meta-linha">
        <b>Meta de {mes.slice(5, 7)}/{mes.slice(0, 4)}</b>
        <span className="num">{m.percentual}%</span>
      </div>
      <div className="barra" role="img" aria-label={`${m.percentual}% da meta do mês`}>
        <i style={{ width: larguraDaBarra(m.percentual) }} />
      </div>
      {m.meta === null ? null : (
        <span className="nota">
          {formatarDinheiro(centavos(m.recebido))} de {formatarDinheiro(centavos(m.meta))}
        </span>
      )}
    </div>
  )
}

/** O aviso contra lançar o mesmo pagamento duas vezes. Vem do servidor. */
function AvisoDeRepeticao({ estado }: { estado: ReturnType<typeof useDados<ListaDeRecebimentos>> }) {
  const itens = estado.dados?.itens ?? []
  if (itens.length === 0) return null
  return (
    <div className="aviso-forte">
      <b>Recebimentos desta paciente nos últimos 7 dias</b>
      <p className="nota" style={{ margin: 0 }}>
        Confira para não lançar o mesmo pagamento duas vezes.
      </p>
      <div className="linhas" style={{ marginBottom: 0 }}>
        {itens.map((r) => (
          <LinhaDeRecebimento key={r.id} r={r} />
        ))}
      </div>
    </div>
  )
}

/**
 * "Paciente com saldo em aberto".
 *
 * `temSaldo` é booleano e derivado no servidor — é ele que decide se o aviso
 * aparece. O valor pode vir `null` (sem `valores`), e o aviso continua
 * aparecendo: saber QUE existe saldo é o que faz a recepção perguntar.
 */
function AvisoDeSaldo({ estado }: { estado: ReturnType<typeof useDados<SaldoDoPaciente>> }) {
  const s = estado.dados
  if (s === null || !s.temSaldo) return null
  return (
    <div className="aviso-forte">
      <b>Paciente com saldo em aberto</b>
      <p className="nota" style={{ margin: 0 }}>
        {s.saldo === null
          ? 'Confirme com a paciente se ela quer quitar parte do valor hoje.'
          : `${formatarDinheiro(centavos(s.saldo))} em aberto. Para receber uma parcela, escolha “Saldo em aberto”.`}
      </p>
    </div>
  )
}

function LinhaDeRecebimento({
  r,
  aoEstornar,
}: {
  r: RecebimentoNaLista
  /** `motivo` só na sessão de suporte (o servidor o exige do operador). */
  aoEstornar?: (motivo?: string) => Promise<void>
}) {
  const [confirmando, setConfirmando] = useState(false)
  const [estornando, setEstornando] = useState(false)
  const suporte = useEhSuporte()
  const [motivo, setMotivo] = useState('')
  const [motivoTocado, setMotivoTocado] = useState(false)
  // Só o recebimento AVULSO se estorna aqui. O pagamento de dentro de um
  // atendimento ("Consulta realizada") se desfaz reabrindo o atendimento: uma
  // segunda porta para o mesmo estorno esquece de reabrir a tarefa.
  const avulso = ehPagamento(r.tipo) && aoEstornar !== undefined
  return (
    <div className="linha" data-estornado={r.estornado ? 'sim' : 'nao'}>
      <div className="info">
        <b>{r.paciente}</b>
        <small>
          {r.tipo} · {resumoDasPartes(r.partes, formatarDinheiro) ?? r.forma} · {diaEmTexto(r.em)} · {r.registradoPor}
          {r.estornado ? ' · estornado' : ''}
        </small>
        {r.estornado || aoEstornar === undefined ? null : !avulso ? (
          <small>
            Este pagamento faz parte de um atendimento. Para desfazer, abra o atendimento e use{' '}
            <b>Reabrir orçamento</b> ou <b>Excluir orçamento</b> (a consulta continua).{' '}
            <Link
              href={`/pacientes/${r.pacienteId}${r.tarefaId === null ? '' : `?tarefa=${r.tarefaId}`}`}
            >
              Abrir o atendimento
            </Link>
          </small>
        ) : confirmando ? (
          <small>
            Estornar este recebimento? Ele deixa de contar no caixa e fica registrado como estornado.{' '}
            {suporte ? (
              <CampoDeMotivoDeSuporte valor={motivo} aoMudar={setMotivo} tocado={motivoTocado} />
            ) : null}
            <button
              type="button"
              className="btn ghost"
              disabled={estornando}
              onClick={async () => {
                if (suporte && !validarMotivoDeSuporte(motivo).ok) {
                  setMotivoTocado(true)
                  return
                }
                setEstornando(true)
                await aoEstornar?.(suporte ? motivo.trim() : undefined)
                setEstornando(false)
                setConfirmando(false)
              }}
            >
              {estornando ? 'Estornando…' : 'Confirmar estorno'}
            </button>{' '}
            <button type="button" className="btn ghost" onClick={() => setConfirmando(false)}>
              Voltar
            </button>
          </small>
        ) : (
          <small>
            <button type="button" className="btn ghost" onClick={() => setConfirmando(true)}>
              Estornar
            </button>
          </small>
        )}
      </div>
      <span className="valor">{formatarDinheiro(centavos(r.valor))}</span>
    </div>
  )
}
