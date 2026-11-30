'use client'

import type { BriefingCompleto, BriefingSaida } from '@fir/contracts'
import {
  CITACOES_DO_MAPA,
  mapaDeMaturidade,
  PLANO_DO_MES,
  respostaVazia,
  ROTULO_DA_FAIXA,
  textoDoRelatorioDoMapa,
  type FaixaDoMapa,
  type MapaDeMaturidade,
  type RespostaDoBriefing,
} from '@fir/domain'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { Toast } from '@/components/estados'
import { chamar, ErroDaApi } from '@/lib/api'
import { diaCurto, diaEmTexto } from '@/lib/formato'
import { copiarTexto } from './briefing-carregar'
import { caminhoDoBriefing, caminhoDoMapa } from './briefing-do-cliente'

/**
 * **O MAPA DE MATURIDADE DE GESTÃO** (`vRelatorio`, protótipo da Firmare
 * Gestão L2286–2318; `radarSVG`, L2263–2272).
 *
 * Tudo o que é número vem de `mapaDeMaturidade` (`@fir/domain`), a mesma
 * função que o servidor usa: índice, faixa, pilares, prioridades e pontos de
 * atuação. Aqui só há desenho. A única subtração da tela é a variação
 * "+N desde dd/mm" entre dois índices que o domínio já calculou.
 *
 * Na reaplicação, o polígono tracejado e os marcadores das barras são o mapa
 * inicial (`briefing.base`), e "Na voz de quem lidera" vem das respostas
 * dele: as falas foram perguntadas lá.
 */

const emTexto = (v: RespostaDoBriefing | undefined): string =>
  v === undefined ? '' : typeof v === 'string' ? v : v.join(', ')

export function MapaDoBriefing({ briefing: b }: { briefing: BriefingCompleto }) {
  const router = useRouter()
  const [recado, setRecado] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState(false)

  const m = mapaDeMaturidade(b.respostas)
  const mapaInicial = b.base !== null ? mapaDeMaturidade(b.base.respostas) : null
  const voz = b.base?.respostas ?? b.respostas
  const reaplicacao = b.tipo === 'reaplicacao'

  const voltar = (
    <Link className="link brief-voltar" href={caminhoDoBriefing(b.clienteId, b.id)}>
      ← Briefing
    </Link>
  )

  if (b.programa !== 'Gestão' || m.indice === null || m.faixa === null) {
    return (
      <div className="mapa">
        <div>{voltar}</div>
        <section className="brief-vazio">
          <h1 className="mapa-vazio-titulo">Mapa de Maturidade</h1>
          <p>
            {b.programa !== 'Gestão'
              ? 'O Mapa de Maturidade é do programa Gestão. Este briefing é de outro programa.'
              : 'Responda as perguntas dos cinco pilares no briefing para gerar o mapa.'}
          </p>
        </section>
      </div>
    )
  }

  const faixa = ROTULO_DA_FAIXA[m.faixa]
  const variacao = mapaInicial !== null && mapaInicial.indice !== null ? m.indice - mapaInicial.indice : null
  const citacoes = CITACOES_DO_MAPA.filter((c) => !respostaVazia(voz[c.perguntaId]))
  const temNotas = !respostaVazia(voz.controle_0_10) || !respostaVazia(voz.sem_voce_0_10)
  const nota = (id: string): string => (respostaVazia(voz[id]) ? '—' : emTexto(voz[id]))
  const nomeDoPilar = (id: string): string => m.pilares.find((p) => p.id === id)?.nome ?? id
  const prioritario = (id: string): boolean => m.pilares.some((p) => p.id === id && p.prioridade)

  const copiar = async () => {
    const ok = await copiarTexto(textoDoRelatorioDoMapa(b.nomeDoCliente, b.respostas, voz))
    setRecado(ok ? 'Texto do relatório copiado.' : 'Não consegui copiar o texto neste navegador.')
  }

  const reaplicar = async () => {
    setOcupado(true)
    try {
      const r = await chamar<BriefingSaida>(`v1/carteira/briefings/${encodeURIComponent(b.id)}/reaplicar`, {
        method: 'POST',
      })
      router.push(caminhoDoBriefing(r.briefing.clienteId, r.briefing.id))
    } catch (e) {
      setRecado(e instanceof ErroDaApi ? e.message : 'Não foi possível criar a reaplicação. Confira a conexão.')
      setOcupado(false)
    }
  }

  return (
    <div className="mapa">
      <div className="mapa-topo">
        {voltar}
        <div className="brief-acoes">
          <button type="button" className="btn ghost" onClick={() => void copiar()}>
            Copiar texto do relatório
          </button>
          {!reaplicacao ? (
            <button
              type="button"
              className={b.reaplicacaoMaisRecenteId !== null ? 'btn ghost' : 'btn'}
              disabled={ocupado}
              onClick={() => void reaplicar()}
            >
              {b.reaplicacaoMaisRecenteId !== null ? 'Nova reaplicação' : 'Reaplicar o mapa'}
            </button>
          ) : null}
          {b.reaplicacaoMaisRecenteId !== null ? (
            <Link className="btn" href={caminhoDoMapa(b.clienteId, b.reaplicacaoMaisRecenteId)}>
              Ver reaplicação
            </Link>
          ) : null}
        </div>
      </div>

      <section className="mapa-abertura">
        <div className="mapa-abertura-texto">
          <div className="eyebrow">
            {reaplicacao ? 'Reaplicação do' : 'Programa de Gestão FIR ·'} Mapa de Maturidade de Gestão
          </div>
          <h1 className="mapa-nome">{b.nomeDoCliente}</h1>
          <div className="mapa-indice">
            <b className="num">{m.indice}</b>
            <span>de 100</span>
            {variacao !== null && b.base !== null ? (
              <em className={variacao >= 0 ? 'num mapa-sobe' : 'num mapa-desce'}>
                {variacao >= 0 ? '+' : '−'}
                {Math.abs(variacao)} desde {diaCurto(b.base.dia)}
              </em>
            ) : null}
          </div>
          <span className={`mapa-faixa mapa-faixa-${m.faixa}`}>{faixa}</span>
          <p className="mapa-leitura">
            A clínica está em <b>{faixa.toLowerCase()}</b>.
            {m.maisForte !== null && m.maisFraco !== null ? (
              <>
                {' '}
                O pilar mais forte é <b>{m.maisForte.nome}</b> (<span className="num">{m.maisForte.indice}</span>) e o
                que mais pede atenção é <b>{m.maisFraco.nome}</b> (<span className="num">{m.maisFraco.indice}</span>).
              </>
            ) : null}{' '}
            {m.lacunas.length > 0 ? (
              <>
                Foram identificados{' '}
                <b>
                  <span className="num">{m.lacunas.length}</span> pontos de atuação imediata
                </b>
                .
              </>
            ) : (
              'Não há pontos críticos.'
            )}
            {temNotas ? (
              <>
                {' '}
                Quem lidera se sente <b className="num">{nota('controle_0_10')}/10</b> no controle e avalia que a
                clínica funciona <b className="num">{nota('sem_voce_0_10')}/10</b> sem a sua presença.
              </>
            ) : null}
          </p>
          <p className="brief-secao-nota">
            <span className="num">{diaEmTexto(b.dia)}</span>
            {b.conduzidoPor !== null ? ` · conduzido por ${b.conduzidoPor}` : ''}
          </p>
        </div>
        <div className="mapa-abertura-radar">
          <Radar mapa={m} inicial={mapaInicial} />
          {mapaInicial !== null ? (
            <div className="mapa-legenda">
              <span>
                <i className="mapa-legenda-traco" aria-hidden="true" /> agora
              </span>
              <span>
                <i className="mapa-legenda-traco mapa-legenda-tracejado" aria-hidden="true" /> mapa inicial
              </span>
            </div>
          ) : null}
        </div>
      </section>

      <ul className="mapa-pilares">
        {m.pilares.map((p, i) => {
          const antes = mapaInicial?.pilares[i]?.indice ?? null
          return (
            <li key={p.id} className="mapa-pilar">
              <div className="mapa-pilar-topo">
                <span>{p.nome}</span>
                <b className={`num mapa-tom-${p.faixa ?? 'vazio'}`}>{p.indice ?? '—'}</b>
              </div>
              <BarraDoPilar indice={p.indice} faixa={p.faixa} antes={antes} nome={p.nome} />
              <div className="mapa-pilar-nota">
                {p.faixa !== null ? ROTULO_DA_FAIXA[p.faixa] : 'sem respostas'}
                {p.prioridade ? (
                  <>
                    {' · '}
                    <b className="mapa-prioridade">prioridade</b>
                  </>
                ) : null}
              </div>
            </li>
          )
        })}
      </ul>

      {citacoes.length > 0 ? (
        <section className="mapa-secao" aria-labelledby="mapa-voz">
          <h2 id="mapa-voz">Na voz de quem lidera</h2>
          <div className="mapa-citacoes">
            {citacoes.map((c) => (
              <figure key={c.perguntaId}>
                <blockquote>“{emTexto(voz[c.perguntaId])}”</blockquote>
                <figcaption>{c.rotulo}</figcaption>
              </figure>
            ))}
          </div>
        </section>
      ) : null}

      <section className="mapa-secao" aria-labelledby="mapa-prioridades">
        <div className="mapa-secao-cabeca">
          <h2 id="mapa-prioridades">Prioridades do mês</h2>
          <span>As três ações que mais mudam a clínica nos próximos 30 dias</span>
        </div>
        {m.prioridades.length > 0 ? (
          <ol className="mapa-prioridades">
            {m.prioridades.map((g, i) => (
              <li key={g.perguntaId}>
                <span className="mapa-numero num" aria-hidden="true">
                  {i + 1}
                </span>
                <div>
                  <b>{g.acao}</b>
                  <div className="mapa-mudo">
                    {g.nomeDoPilar} · hoje: {g.hoje}
                  </div>
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="nota">Nenhuma ação crítica.</p>
        )}
      </section>

      <section className="mapa-secao" aria-labelledby="mapa-pontos">
        <div className="mapa-secao-cabeca">
          <h2 id="mapa-pontos">Pontos de atuação imediata</h2>
          <span>
            <span className="num">{m.lacunas.length}</span> respostas nos dois níveis mais baixos
          </span>
        </div>
        {m.lacunas.length > 0 ? (
          <ul className="mapa-pontos">
            {m.lacunas.map((g) => (
              <li key={g.perguntaId}>
                <span className={`mapa-faixa mapa-faixa-${g.nota === 0 ? 'critico' : 'atencao'}`}>{g.nomeDoPilar}</span>
                <div className="mapa-ponto-texto">
                  <div className="mapa-ponto-pergunta">{g.pergunta}</div>
                  <div className="mapa-mudo">
                    Hoje: {g.hoje}
                    {g.oQueFoiDito !== null ? ` · “${g.oQueFoiDito}”` : ''}
                  </div>
                  <div className="mapa-acao">Ação: {g.acao}</div>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="nota">Nenhum ponto crítico.</p>
        )}
      </section>

      <section className="mapa-secao" aria-labelledby="mapa-plano">
        <div className="mapa-secao-cabeca">
          <h2 id="mapa-plano">Implantação em 4 semanas</h2>
          <span>Itens dos pilares prioritários em destaque</span>
        </div>
        <div className="mapa-semanas">
          {PLANO_DO_MES.map((w) => (
            <div key={w.semana} className="mapa-semana">
              <div className="eyebrow">
                Semana <span className="num">{w.semana}</span>
              </div>
              <b>{w.titulo}</b>
              <ul>
                {w.itens.map((x) => (
                  <li key={x.texto} className={prioritario(x.pilar) ? 'mapa-item-prioritario' : undefined}>
                    <i aria-hidden="true" />
                    <span>
                      {x.texto}
                      <small>
                        {nomeDoPilar(x.pilar)}
                        {prioritario(x.pilar) ? ' · prioridade' : ''}
                      </small>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <p className="brief-secao-nota">
          Na semana 4 o mapa é reaplicado com as mesmas perguntas, e a evolução de cada pilar aparece neste relatório.
        </p>
      </section>

      <Toast recado={recado} aoFechar={() => setRecado(null)} />
    </div>
  )
}

/* ───────── desenho ───────── */

const LARGURA = 440
const ALTURA = 330
const CX = 220
const CY = 165
const RAIO = 110

/**
 * O vértice do pilar `i` (de `n`) para um valor de 0 a 100, em unidades do
 * `viewBox`. Geometria de desenho, arredondada ao inteiro: não é número de
 * negócio e nada é lido de volta daqui.
 */
function ponto(i: number, n: number, valor: number): readonly [number, number] {
  const angulo = -Math.PI / 2 + (i * 2 * Math.PI) / n
  return [Math.round(CX + (Math.cos(angulo) * RAIO * valor) / 100), Math.round(CY + (Math.sin(angulo) * RAIO * valor) / 100)]
}

const poligono = (valores: readonly (number | null)[]): string =>
  valores.map((v, i) => ponto(i, valores.length, v ?? 0).join(',')).join(' ')

/** O radar dos cinco pilares. Cores só por classe, com as variáveis do tema. */
function Radar({ mapa, inicial }: { mapa: MapaDeMaturidade; inicial: MapaDeMaturidade | null }) {
  const n = mapa.pilares.length
  const valores = mapa.pilares.map((p) => p.indice)
  const descricao = mapa.pilares.map((p) => `${p.curto} ${p.indice ?? 'sem resposta'}`).join(', ')
  return (
    <svg
      className="mapa-radar"
      viewBox={`0 0 ${LARGURA} ${ALTURA}`}
      role="img"
      aria-label={`Mapa de maturidade por pilar: ${descricao}`}
    >
      {[25, 50, 75, 100].map((v) => (
        <polygon key={v} className="mapa-radar-grade" points={poligono(mapa.pilares.map(() => v))} />
      ))}
      {mapa.pilares.map((p, i) => {
        const [x, y] = ponto(i, n, 100)
        const [lx, ly] = ponto(i, n, 128)
        const ancora = Math.abs(lx - CX) < 8 ? 'middle' : lx > CX ? 'start' : 'end'
        return (
          <g key={p.id}>
            <line className="mapa-radar-grade" x1={CX} y1={CY} x2={x} y2={y} />
            <text className="mapa-radar-rotulo" x={lx} y={ly + 4} textAnchor={ancora}>
              {p.curto}
            </text>
            <text className="mapa-radar-valor" x={lx} y={ly + 19} textAnchor={ancora}>
              {p.indice ?? '—'}
            </text>
          </g>
        )
      })}
      {inicial !== null ? (
        <polygon className="mapa-radar-inicial" points={poligono(inicial.pilares.map((p) => p.indice))} />
      ) : null}
      <polygon className="mapa-radar-agora" points={poligono(valores)} />
      {valores.map((v, i) => {
        if (v === null) return null
        const [x, y] = ponto(i, n, v)
        return <circle key={mapa.pilares[i]?.id ?? i} className="mapa-radar-ponto" cx={x} cy={y} r={3.5} />
      })}
    </svg>
  )
}

/** A barra de um pilar, em SVG para não precisar de `style` inline; o traço é o mapa inicial. */
function BarraDoPilar({
  indice,
  faixa,
  antes,
  nome,
}: {
  indice: number | null
  faixa: FaixaDoMapa | null
  antes: number | null
  nome: string
}) {
  const rotulo =
    indice === null ? `${nome}: sem respostas` : `${nome}: ${indice} de 100${antes !== null ? `, antes ${antes}` : ''}`
  return (
    <svg className="mapa-barra" viewBox="0 0 100 8" preserveAspectRatio="none" role="img" aria-label={rotulo}>
      <rect className="mapa-barra-fundo" x={0} y={2} width={100} height={4} />
      {indice !== null && indice > 0 ? (
        <rect className={`mapa-barra-cheia mapa-barra-${faixa ?? 'vazio'}`} x={0} y={2} width={indice} height={4} />
      ) : null}
      {antes !== null ? <rect className="mapa-barra-antes" x={Math.min(antes, 99)} y={0} width={1} height={8} /> : null}
    </svg>
  )
}
