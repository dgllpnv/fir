'use client'

import { LIMITE_DA_RESPOSTA, type BriefingCompleto, type BriefingSaida, type BriefingSalvoSaida } from '@fir/contracts'
import {
  blocosDoBriefing,
  pendentesDoBriefing,
  PERGUNTA_DE_IMPRESSOES,
  PROGRAMAS,
  progressoDoBriefing,
  respostaVazia,
  ROTEIRO,
  SUFIXO_DA_NOTA,
  textoDasPendenciasDaCliente,
  textoDoResumoDoBriefing,
  type BlocoDoRoteiro,
  type ConteudoDoBriefing,
  type Pergunta,
  type RespostaDoBriefing,
} from '@fir/domain'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Toast } from '@/components/estados'
import { Modal } from '@/components/modal'
import { chamar, ErroDaApi } from '@/lib/api'
import { diaEmTexto } from '@/lib/formato'
import { copiarTexto } from './briefing-carregar'
import { caminhoDoMapa } from './briefing-do-cliente'
import { criarFilaDeSalvamento, type DestinoDoErro, type EstadoDoSalvamento } from './briefing-fila'
import { BarraDeProgresso } from './roteiro-barra'
import { PerguntaDoEnsaio, type AoMudarEnsaio } from './roteiro-campo'
import { alternarSituacao, divisaoArredondada, progresso, type EstadoDoEnsaio } from './roteiro-ensaio'

/**
 * **CONDUZIR O BRIEFING, GRAVANDO** (`vDiag`, protótipo da Firmare Gestão
 * L2231–2256; `painelPendencias`, L2339–2352).
 *
 * É a tela do ensaio com gravação: mesma estrutura, mesmas classes, os
 * mesmos campos (`PerguntaDoEnsaio`). O que muda é que cada resposta vai para
 * o servidor enquanto a pessoa digita, pela fila de `briefing-fila.ts`.
 *
 * **Nunca perder resposta digitada** é o requisito desta tela:
 *  - o que se digita fica no estado da página na hora (otimista) e entra na
 *    fila; texto espera uma pausa curta, escolha e saída de campo salvam já;
 *  - se o envio falha, o texto continua na tela e a fila tenta de novo;
 *  - sair com alteração não salva pede confirmação ao navegador, e "Pausar",
 *    "← Cliente" e "Mapa de Maturidade" só saem depois de salvar.
 *
 * As respostas não vão para `localStorage` nem `sessionStorage`: só a
 * memória da página e o servidor.
 *
 * Fora daqui, de propósito: transcrição, IA e geração de tarefas. Por isso
 * não há o aviso do bloco de encerramento que promete tarefas automáticas,
 * nem o selo "cadastro" (nada é levado ao cadastro ao concluir).
 *
 * Nenhuma conta nova: progresso, pendências e textos saem de `@fir/domain`.
 */

const TIPOS_DE_DIGITAR: readonly Pergunta['tipo'][] = ['curto', 'texto', 'num', 'moeda', 'pct', 'porFuncao']
const TIPOS_DE_TEXTO_LIVRE: readonly Pergunta['tipo'][] = ['curto', 'texto', 'nivel']
const LIMITE_DO_ITEM = 200

const PERGUNTAS_DE_DIGITAR: ReadonlySet<string> = new Set(
  ROTEIRO.flatMap((b) => b.perguntas)
    .filter((p) => TIPOS_DE_DIGITAR.includes(p.tipo))
    .map((p) => p.id),
)

/** Texto digitado espera a pausa; escolha (rádio, caixa, lista, data) salva na hora. */
const esperaAPausa = (id: string): boolean => id.endsWith(SUFIXO_DA_NOTA) || PERGUNTAS_DE_DIGITAR.has(id)

/** O mesmo limite que o servidor aplica: o que passa dele nunca seria salvo. */
function noLimite(v: string | readonly string[]): string | string[] {
  return typeof v === 'string' ? v.slice(0, LIMITE_DA_RESPOSTA) : v.map((x) => x.slice(0, LIMITE_DO_ITEM))
}

const DICA_DAS_IMPRESSOES = 'Uso interno. Escreva como se ela fosse ler: ela tem direito de pedir.'

/** As perguntas como esta tela mostra: sem o selo "cadastro" e com a dica própria das impressões. */
function paraEstaTela(b: BlocoDoRoteiro): BlocoDoRoteiro {
  return {
    ...b,
    perguntas: b.perguntas.map((p): Pergunta => {
      const { campo: _campo, ...semSelo } = p
      return p.id === PERGUNTA_DE_IMPRESSOES ? { ...semSelo, dica: DICA_DAS_IMPRESSOES } : semSelo
    }),
  }
}

function destinoDoErro(e: unknown): DestinoDoErro {
  if (!(e instanceof ErroDaApi)) return 'repetir'
  if (e.codigo === 'BRIEFING_CONCLUIDO') return 'concluido'
  return e.status >= 500 || e.status === 408 || e.status === 429 ? 'repetir' : 'parar'
}

type Conteudo = {
  readonly tipo: ConteudoDoBriefing['tipo']
  readonly programa: ConteudoDoBriefing['programa']
  readonly respostas: Readonly<Record<string, RespostaDoBriefing>>
  readonly situacoes: ConteudoDoBriefing['situacoes']
  readonly quem: ConteudoDoBriefing['quem']
}

const comoEnsaio = (c: Conteudo): EstadoDoEnsaio => ({
  programa: c.programa,
  resp: c.respostas,
  st: c.situacoes,
  quem: c.quem,
})

export function TelaDoBriefing({ inicial }: { inicial: BriefingCompleto }) {
  const router = useRouter()
  const prefixo = useId().replace(/:/g, '')
  const ancora = (id: string) => `${prefixo}-bl-${id}`
  const caminhoDaFicha = `/carteira/clientes/${encodeURIComponent(inicial.clienteId)}?aba=diagnostico`

  const [conteudo, setConteudo] = useState<Conteudo>(() => ({
    tipo: inicial.tipo,
    programa: inicial.programa,
    respostas: inicial.respostas,
    situacoes: inicial.situacoes,
    quem: inicial.quem,
  }))
  // O estado mais novo, para as ações calcularem a alteração sem esperar o desenho.
  const atual = useRef(conteudo)
  const [status, setStatus] = useState(inicial.status)
  const [recado, setRecado] = useState<string | null>(null)
  const [resumoAberto, setResumoAberto] = useState(false)
  const [ocupado, setOcupado] = useState(false)

  const [fila] = useState(() =>
    criarFilaDeSalvamento({
      enviar: (corpo, aoSair) =>
        chamar<BriefingSalvoSaida>(`v1/carteira/briefings/${encodeURIComponent(inicial.id)}`, {
          method: 'PATCH',
          body: JSON.stringify(corpo),
          // A página saindo de vista: o navegador termina o pedido mesmo assim.
          ...(aoSair ? { keepalive: true } : {}),
        }),
      classificar: destinoDoErro,
    }),
  )
  const [salvamento, setSalvamento] = useState<EstadoDoSalvamento>(() => fila.estado())

  useEffect(() => {
    const sair = fila.assinar((e) => {
      setSalvamento(e)
      // O servidor recusou porque alguém concluiu o briefing: trava os campos.
      if (e.tag === 'concluido') setStatus('concluido')
    })
    return sair
  }, [fila])

  useEffect(() => {
    const antesDeSair = (e: BeforeUnloadEvent) => {
      if (!fila.temNaoSalvo()) return
      void fila.salvarAgora(true)
      e.preventDefault()
      e.returnValue = ''
    }
    const aoEsconder = () => {
      if (document.visibilityState === 'hidden' && fila.temNaoSalvo()) void fila.salvarAgora(true)
    }
    window.addEventListener('beforeunload', antesDeSair)
    document.addEventListener('visibilitychange', aoEsconder)
    return () => {
      window.removeEventListener('beforeunload', antesDeSair)
      document.removeEventListener('visibilitychange', aoEsconder)
      // "Voltar" do navegador desmonta a tela sem passar pelos botões: manda o que falta.
      if (fila.temNaoSalvo()) void fila.salvarAgora(true)
    }
  }, [fila])

  const travado = status === 'concluido'

  const mudar = useCallback((novo: Conteudo) => {
    atual.current = novo
    setConteudo(novo)
  }, [])

  const acoes = useMemo<AoMudarEnsaio>(
    () => ({
      responder(id, valor) {
        const v = noLimite(valor)
        const c = atual.current
        mudar({ ...c, respostas: { ...c.respostas, [id]: v } })
        fila.registrar({ respostas: { [id]: respostaVazia(v) ? null : v } })
        if (!esperaAPausa(id)) void fila.salvarAgora()
      },
      marcar(id, situacao) {
        const c = atual.current
        const novo = alternarSituacao(comoEnsaio(c), id, situacao)
        mudar({ ...c, situacoes: novo.st, quem: novo.quem })
        const quem = novo.quem[id]
        fila.registrar({
          situacoes: { [id]: novo.st[id] ?? null },
          ...(quem !== undefined && quem !== c.quem[id] ? { quem: { [id]: quem } } : {}),
        })
        void fila.salvarAgora()
      },
      quemResponde(id, quem) {
        const c = atual.current
        mudar({ ...c, quem: { ...c.quem, [id]: quem } })
        fila.registrar({ quem: { [id]: quem } })
        void fila.salvarAgora()
      },
    }),
    [fila, mudar],
  )

  const trocarPrograma = (valor: string) => {
    const programa = PROGRAMAS.find((p) => p === valor)
    if (programa === undefined) return
    mudar({ ...atual.current, programa })
    fila.registrar({ programa })
    void fila.salvarAgora()
  }

  const NAO_SALVOU = 'Não foi possível salvar agora. Suas respostas continuam nesta tela. Tente de novo antes de sair.'

  /** Sai da tela só depois de salvar tudo. */
  const sairPara = async (destino: string) => {
    setOcupado(true)
    if (await fila.salvarAgora()) router.push(destino)
    else {
      setRecado(NAO_SALVOU)
      setOcupado(false)
    }
  }

  const concluirOuReabrir = async () => {
    setOcupado(true)
    try {
      if (travado) {
        const r = await chamar<BriefingSaida>(`v1/carteira/briefings/${encodeURIComponent(inicial.id)}/reabrir`, {
          method: 'POST',
        })
        setStatus(r.briefing.status)
        // O que ficou guardado enquanto estava concluído vai agora.
        fila.desbloquear()
        setRecado('Briefing reaberto.')
      } else {
        if (!(await fila.salvarAgora())) {
          setRecado('Não foi possível salvar as últimas respostas. O briefing não foi concluído. Tente de novo.')
          return
        }
        const r = await chamar<BriefingSaida>(`v1/carteira/briefings/${encodeURIComponent(inicial.id)}/concluir`, {
          method: 'POST',
        })
        setStatus(r.briefing.status)
        setRecado('Briefing concluído. As respostas ficam na ficha da cliente.')
      }
    } catch (e) {
      setRecado(e instanceof ErroDaApi ? e.message : 'Não consegui falar com o servidor. Confira a conexão.')
    } finally {
      setOcupado(false)
    }
  }

  const ensaio = useMemo(() => comoEnsaio(conteudo), [conteudo])
  const blocos = useMemo(
    () => blocosDoBriefing(conteudo.tipo, conteudo.programa).map(paraEstaTela),
    [conteudo.tipo, conteudo.programa],
  )
  const { tratadas, total } = progressoDoBriefing(conteudo)
  const pend = pendentesDoBriefing(conteudo)
  const daCliente = pend.filter((p) => (conteudo.quem[p.id] ?? 'cliente') === 'cliente')
  const daFirmare = pend.filter((p) => conteudo.quem[p.id] === 'firmare')

  const copiarPendencias = async () => {
    const ok = await copiarTexto(textoDasPendenciasDaCliente(conteudo))
    setRecado(ok ? 'Lista copiada. Cole na conversa com a cliente.' : 'Não consegui copiar a lista neste navegador.')
  }

  return (
    <div className="brief-ensaio">
      <div>
        <button type="button" className="link brief-voltar" disabled={ocupado} onClick={() => void sairPara(caminhoDaFicha)}>
          ← Cliente
        </button>
      </div>

      <header className="brief-ensaio-cabeca">
        <div className="eyebrow">Briefing Firmare · versão {inicial.versao}</div>
        <h1 className="titulo">{inicial.nomeDoCliente}</h1>
        <div className="brief-ensaio-linha">
          <label className="brief-programa-rotulo" htmlFor={`${prefixo}-programa`}>
            Programa
          </label>
          <select
            id={`${prefixo}-programa`}
            className="brief-entrada brief-programa-escolha"
            value={conteudo.programa}
            disabled={inicial.tipo === 'reaplicacao' || travado}
            onChange={(e) => trocarPrograma(e.target.value)}
          >
            {PROGRAMAS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <span className="brief-contagem">
            <span className="num">
              {tratadas} de {total}
            </span>{' '}
            perguntas tratadas
            {pend.length > 0 ? (
              <>
                {' · '}
                <b className="brief-aviso-pendente num">{pend.length} para perguntar depois</b>
              </>
            ) : null}
            {' · '}
            {travado ? 'Concluído' : 'Em andamento'}
            {' · '}
            {inicial.conduzidoPor !== null ? `${inicial.conduzidoPor}, ` : ''}
            <span className="num">{diaEmTexto(inicial.dia)}</span>
          </span>
        </div>
        {/*
          O programa de partida vem do cadastro (`programaPadrao`, como no
          protótipo): cliente só de FIR Clinic abre em Comercial, que não tem
          os cinco pilares. Sem este aviso, quem veio buscar o Mapa não sabe
          que ele depende da escolha acima.
        */}
        {conteudo.programa !== 'Gestão' && inicial.tipo === 'inicial' ? (
          <p className="nota" role="note" style={{ margin: 0 }}>
            O Mapa de Maturidade sai do programa <b>Gestão</b>.
            {travado ? '' : ' Para gerar o mapa, troque o programa acima: as respostas já dadas ficam guardadas.'}
          </p>
        ) : null}
        <div className="brief-acoes">
          {conteudo.programa === 'Gestão' ? (
            <button
              type="button"
              className="btn ghost"
              disabled={ocupado}
              onClick={() => void sairPara(caminhoDoMapa(inicial.clienteId, inicial.id))}
            >
              Mapa de Maturidade
            </button>
          ) : null}
          <button type="button" className="btn ghost" disabled={ocupado} onClick={() => void sairPara(caminhoDaFicha)}>
            Pausar e continuar depois
          </button>
          <button type="button" className="btn ghost" onClick={() => setResumoAberto(true)}>
            Ver resumo
          </button>
          <button type="button" className="btn" disabled={ocupado} onClick={() => void concluirOuReabrir()}>
            {travado ? 'Reabrir' : 'Concluir briefing'}
          </button>
        </div>
      </header>

      {travado ? (
        <p className="brief-faixa-ensaio" role="note">
          <b>Briefing concluído.</b> Para mudar uma resposta, toque em Reabrir.
          {fila.temNaoSalvo() ? ' Há respostas desta tela que ainda não foram salvas: elas vão ao reabrir.' : ''}
        </p>
      ) : null}

      <BarraDeProgresso
        valor={total > 0 ? divisaoArredondada(tratadas * 100, total) : 0}
        rotulo={`${tratadas} de ${total} perguntas tratadas`}
      />

      <div className="brief-ensaio-grade">
        <nav className="brief-indice-nav" aria-label="Blocos do briefing">
          <details className="brief-indice-dobra">
            <summary>
              Ir para um bloco <span className="num">· {blocos.length} blocos</span>
            </summary>
            <ol>
              {blocos.map((b, i) => {
                const [a, z] = progresso(ensaio, b)
                return (
                  <li key={b.id}>
                    <a href={`#${ancora(b.id)}`}>
                      <span>
                        {i + 1}. {b.titulo}
                      </span>
                      <b className={a === z ? 'num brief-completo' : 'num'}>
                        {a}/{z}
                      </b>
                    </a>
                  </li>
                )
              })}
              <li>
                <a href={`#${ancora('pendencias')}`}>
                  <span>Pendências</span>
                  <b className={pend.length > 0 ? 'num brief-aviso-pendente' : 'num brief-completo'}>{pend.length}</b>
                </a>
              </li>
            </ol>
          </details>
        </nav>

        {/* Sair de um campo salva na hora (o `blur` do React sobe até aqui). */}
        <div
          className="brief-blocos"
          onBlur={() => {
            if (fila.temNaoSalvo()) void fila.salvarAgora()
          }}
        >
          <Salvamento estado={salvamento} tentar={() => void fila.salvarAgora()} />

          {blocos.map((b, i) => (
            <section key={b.id} id={ancora(b.id)} className="brief-bloco" aria-labelledby={`${ancora(b.id)}-t`}>
              <div className="brief-bloco-cabeca">
                <h2 id={`${ancora(b.id)}-t`}>
                  <span className="num">{i + 1}.</span> {b.titulo}
                </h2>
              </div>
              <p className="brief-objetivo">{b.objetivo}</p>
              <p className="brief-transicao">“{b.transicao}”</p>
              {b.perguntas.some((p) => TIPOS_DE_TEXTO_LIVRE.includes(p.tipo)) ? (
                <p className="brief-secao-nota">Não escreva nome de paciente.</p>
              ) : null}
              <fieldset className="brief-trava" disabled={travado}>
                <legend className="brief-so-leitor">Perguntas de {b.titulo}</legend>
                {b.perguntas.map((p) => (
                  <PerguntaDoEnsaio key={p.id} bloco={b} pergunta={p} ensaio={ensaio} acoes={acoes} prefixo={prefixo} />
                ))}
              </fieldset>
            </section>
          ))}

          <section id={ancora('pendencias')} className="brief-bloco" aria-labelledby={`${ancora('pendencias')}-t`}>
            <h2 id={`${ancora('pendencias')}-t`}>Pendências do briefing</h2>
            <p className="brief-secao-nota">
              Perguntas marcadas para depois. Ao responder qualquer uma, ela sai daqui sozinha.
            </p>
            {pend.length === 0 ? <p className="nota">Nenhuma pergunta marcada para depois.</p> : null}
            {daCliente.length > 0 ? (
              <div className="brief-pendencias-grupo">
                <div className="eyebrow">
                  A cliente vai responder (<span className="num">{daCliente.length}</span>)
                </div>
                <ul className="brief-pendencias">
                  {daCliente.map((p) => (
                    <li key={p.id}>{p.t}</li>
                  ))}
                </ul>
                <div className="brief-acoes">
                  <button type="button" className="btn ghost" onClick={() => void copiarPendencias()}>
                    Copiar a lista para a cliente
                  </button>
                </div>
              </div>
            ) : null}
            {daFirmare.length > 0 ? (
              <div className="brief-pendencias-grupo">
                <div className="eyebrow">
                  A Firmare vai levantar (<span className="num">{daFirmare.length}</span>)
                </div>
                <ul className="brief-pendencias">
                  {daFirmare.map((p) => (
                    <li key={p.id}>{p.t}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        </div>
      </div>

      {resumoAberto ? (
        <ResumoDoBriefing
          texto={textoDoResumoDoBriefing({
            ...conteudo,
            nomeDoCliente: inicial.nomeDoCliente,
            dia: inicial.dia,
            versao: inicial.versao,
          })}
          aoFechar={() => setResumoAberto(false)}
        />
      ) : null}

      <Toast recado={recado} aoFechar={() => setRecado(null)} />
    </div>
  )
}

const doisDigitos = (n: number): string => String(n).padStart(2, '0')

/**
 * O estado do salvamento, sempre à vista enquanto a pessoa rola as perguntas.
 * A hora é a do aparelho e serve só de sinal ("salvou agora há pouco"): não é
 * data de negócio.
 */
function Salvamento({ estado, tentar }: { estado: EstadoDoSalvamento; tentar: () => void }) {
  const erro = estado.tag === 'erro'
  return (
    <div className={erro ? 'brief-salvamento brief-salvamento-erro' : 'brief-salvamento'} aria-live="polite">
      {estado.tag === 'pendente' || estado.tag === 'salvando' ? <span>Salvando…</span> : null}
      {estado.tag === 'salvo' ? (
        <span>
          Salvo às{' '}
          <span className="num">
            {doisDigitos(estado.em.getHours())}:{doisDigitos(estado.em.getMinutes())}
          </span>
        </span>
      ) : null}
      {estado.tag === 'parado' ? <span>As respostas são salvas enquanto você digita.</span> : null}
      {estado.tag === 'concluido' ? <span>Briefing concluído: reabra para salvar.</span> : null}
      {erro ? (
        <>
          <span>Não foi possível salvar. O que você digitou continua aqui.</span>
          <button type="button" className="link" onClick={tentar}>
            Tentar de novo
          </button>
        </>
      ) : null}
    </div>
  )
}

/** "Ver resumo" (`textoResumoDiag`, L2329–2338): o texto pronto para copiar. As impressões nunca entram. */
function ResumoDoBriefing({ texto, aoFechar }: { texto: string; aoFechar: () => void }) {
  const id = useId()
  const [aviso, setAviso] = useState('')
  const copiar = async () => {
    setAviso((await copiarTexto(texto)) ? 'Resumo copiado.' : 'Não consegui copiar. Selecione o texto e copie.')
  }
  return (
    <Modal titulo="Resumo do briefing" aoFechar={aoFechar}>
      <div className="brief-resumo">
        <label className="brief-so-leitor" htmlFor={id}>
          Texto do resumo
        </label>
        <textarea id={id} className="brief-entrada brief-resumo-texto" readOnly rows={14} value={texto} />
        <p className="brief-secao-nota" aria-live="polite">
          {aviso}
        </p>
        <div className="brief-acoes">
          <button type="button" className="btn" onClick={() => void copiar()}>
            Copiar
          </button>
          <button type="button" className="btn ghost" onClick={aoFechar}>
            Fechar
          </button>
        </div>
      </div>
    </Modal>
  )
}
