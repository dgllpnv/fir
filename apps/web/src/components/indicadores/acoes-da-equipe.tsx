'use client'

import type { AcoesDaEquipe } from '@fir/contracts'
import { type TipoDeIndicador, UNIDADE_MANUAL_PADRAO } from '@fir/domain'
import { useId, useState } from 'react'
import { Carregando, Erro, Vazio } from '@/components/estados'
import { chamar, ErroDaApi } from '@/lib/api'
import { useDados } from '@/lib/dados'
import { rotuloDoMes } from '@/lib/financeiro'
import { ICONE_ANTERIOR, ICONE_PROXIMO } from '@/lib/icones'
import { mudarMes } from '../equipe/aba-metas'
import {
  alvoDigitado,
  CampoDaObservacao,
  CampoDaUnidade,
  type CorpoDaMeta,
  type CorpoDoRealizado,
  MetaDoMes,
  rotuloDaEscala,
} from '../equipe/meta-do-mes'
import { ErroDoCampo, PainelLateral } from './painel-lateral'

/** O texto curto do topo da seção — o pedido dela, em uma linha. */
export const AJUDA_DAS_ACOES = 'Cada pessoa com a sua ação e o seu alvo. A meta do indicador continua uma só.'

/** O que o formulário de "Nova ação com meta" junta antes de virar corpo. */
export type AcaoDigitada = {
  fichaId: string
  nome: string
  unidade: TipoDeIndicador
  alvo: string
  observacao: string
}

/**
 * O CORPO de `POST /v1/metas-de-pessoa/:mes` para uma ação da equipe — puro.
 *
 * A ação É uma "Outra meta" (`manual`) ligada ao KPI: a unidade escolhida, o
 * alvo pela MESMA leitura de `alvoDigitado` (reais por `centavosDoTexto`,
 * nunca `Number(...) * 100`), e a premiação só com `valores` — sem a
 * permissão a API recusa (403), e ausente é "não mexer".
 */
export function corpoDaAcao(
  d: AcaoDigitada,
  kpiId: string,
  podeValores: boolean,
): { corpo: CorpoDaMeta & { fichaId: string; kpiId: string } } | { erro: string; campo: 'pessoa' | 'nome' | 'alvo' } {
  if (d.fichaId === '') return { erro: 'Escolha a pessoa.', campo: 'pessoa' }
  const nome = d.nome.trim()
  if (nome === '') return { erro: 'Escreva a ação.', campo: 'nome' }
  if (nome.length > 60) return { erro: 'A ação vai até 60 caracteres.', campo: 'nome' }
  const alvo = alvoDigitado(d.unidade, d.alvo)
  if ('erro' in alvo) return { erro: alvo.erro, campo: 'alvo' }
  const obs = d.observacao.trim()
  return {
    corpo: {
      fichaId: d.fichaId,
      indicador: 'manual',
      nome,
      unidade: d.unidade,
      ...alvo,
      ...(podeValores && obs !== '' ? { observacaoDaMeta: obs } : {}),
      kpiId,
    },
  }
}

/**
 * **"Ações da equipe"** no detalhe do KPI (ADR
 * 2026-12-06-acoes-da-equipe-no-indicador).
 *
 * O KPI tem UMA meta; aqui ficam as metas por pessoa do mês ligadas a ele —
 * cada uma com dona, ação, alvo, realizado, percentual e premiação. O cartão é
 * o MESMO `MetaDoMes` da aba Metas, e a resposta é a mesma `MetaDePessoa`:
 * sem `valores`, o servidor já apagou o dinheiro e a premiação, e a tela não
 * decide nada.
 *
 * Criar, editar, lançar e remover usam as rotas de metas de sempre — que
 * exigem `pessoas.gerir`. Sem ela, o servidor manda só as ações da própria
 * pessoa (`somenteAsMinhas`), e a tela não oferece escrita.
 *
 * O mês de partida é o do SERVIDOR (o pedido sai sem `?mes=`; regra 24).
 */
export function AcoesDaEquipeNaTela({ kpiId, kpiNome, podeValores }: { kpiId: string; kpiNome: string; podeValores: boolean }) {
  const [mes, setMes] = useState<string | null>(null)
  // Só `?mes=` vai na consulta: o servidor valida com `.strict()` e recusa
  // qualquer outro parâmetro (um `?v=` de recarga derrubou a seção em
  // produção). Recarregar é pelo `recarregar()` do próprio `useDados`.
  const dados = useDados<AcoesDaEquipe>(
    `v1/indicadores/kpis/${kpiId}/acoes-da-equipe${mes === null ? '' : `?mes=${mes}`}`,
  )
  const [criando, setCriando] = useState(false)
  const [salvando, setSalvando] = useState(false)
  const [recado, setRecado] = useState<string | null>(null)
  const d = dados.dados
  const mesNaTela = mes ?? d?.mes ?? null
  const podeGerir = d !== null && !d.somenteAsMinhas

  const agir = async (fn: () => Promise<unknown>, texto: string) => {
    setSalvando(true)
    setRecado(null)
    try {
      await fn()
      dados.recarregar()
      setRecado(texto)
    } catch (x) {
      setRecado(x instanceof ErroDaApi ? x.message : 'Não consegui salvar. Confira a conexão.')
    } finally {
      setSalvando(false)
    }
  }

  return (
    <section className="kd-acoes-da-equipe" aria-labelledby="kd-acoes">
      <div className="kd-coluna-cabeca">
        <h3 id="kd-acoes">Ações da equipe</h3>
        {podeGerir && mesNaTela !== null ? (
          <button type="button" className="btn ghost" onClick={() => setCriando(true)} disabled={salvando}>
            + Nova ação com meta
          </button>
        ) : null}
      </div>
      <p className="kd-nota">{AJUDA_DAS_ACOES}</p>

      {mesNaTela === null ? null : (
        <div className="nav-de-mes">
          <button type="button" className="iconbtn" aria-label="Mês anterior" onClick={() => setMes(mudarMes(mesNaTela, -1))}>
            {ICONE_ANTERIOR}
          </button>
          <b>{rotuloDoMes(mesNaTela)}</b>
          <button type="button" className="iconbtn" aria-label="Próximo mês" onClick={() => setMes(mudarMes(mesNaTela, 1))}>
            {ICONE_PROXIMO}
          </button>
        </div>
      )}

      {recado === null ? null : (
        <p className="kd-nota" role="status" aria-live="polite">
          {recado}
        </p>
      )}

      {dados.erro !== null ? (
        <Erro mensagem={dados.erro} recarregar={dados.recarregar} />
      ) : d === null ? (
        <Carregando linhas={2} fino />
      ) : d.acoes.length === 0 ? (
        <Vazio>
          <p style={{ margin: 0 }}>
            {d.somenteAsMinhas ? 'Nenhuma ação sua ligada a este indicador neste mês.' : 'Nenhuma ação da equipe ligada a este indicador neste mês.'}
          </p>
        </Vazio>
      ) : (
        <div>
          {d.acoes.map((a) => (
            <div key={a.id}>
              <span className="kd-plano-quem" style={{ display: 'block', paddingTop: 8 }}>
                {a.pessoa}
              </span>
              <MetaDoMes
                meta={a}
                mostrarIndicador={false}
                salvando={salvando}
                podeValores={podeValores}
                {...(podeGerir
                  ? {
                      aoLancar: (corpo: CorpoDoRealizado) =>
                        void agir(
                          () => chamar(`v1/metas-de-pessoa/${a.mes}/${a.id}/realizado`, { method: 'PUT', body: JSON.stringify(corpo) }),
                          Object.values(corpo)[0] === null ? 'Resultado apagado.' : 'Resultado salvo.',
                        ),
                      // Sem `kpiId` no corpo: ausente é "não mexer" no vínculo.
                      aoEditar: (corpo: CorpoDaMeta) =>
                        void agir(
                          () => chamar(`v1/metas-de-pessoa/${a.mes}/${a.id}`, { method: 'PUT', body: JSON.stringify(corpo) }),
                          'Ação atualizada.',
                        ),
                      aoRemover: () =>
                        void agir(() => chamar(`v1/metas-de-pessoa/${a.mes}/${a.id}`, { method: 'DELETE' }), 'Ação removida.'),
                    }
                  : {})}
              />
            </div>
          ))}
        </div>
      )}

      {criando && d !== null && mesNaTela !== null ? (
        <PainelDaNovaAcao
          kpiId={kpiId}
          kpiNome={kpiNome}
          mes={mesNaTela}
          pessoas={d.pessoas}
          podeValores={podeValores}
          aoFechar={() => setCriando(false)}
          aoSalvo={(texto) => {
            setCriando(false)
            dados.recarregar()
            setRecado(texto)
          }}
        />
      ) : null}
    </section>
  )
}

/**
 * **"Nova ação com meta"**: pessoa, ação, unidade, alvo e — só com `valores` —
 * a premiação. Vira uma "Outra meta" do mês ligada a este KPI, pela rota de
 * metas de sempre.
 */
function PainelDaNovaAcao({
  kpiId,
  kpiNome,
  mes,
  pessoas,
  podeValores,
  aoFechar,
  aoSalvo,
}: {
  kpiId: string
  kpiNome: string
  mes: string
  pessoas: AcoesDaEquipe['pessoas']
  podeValores: boolean
  aoFechar: () => void
  aoSalvo: (recado: string) => void
}) {
  const id = useId()
  const [fichaId, setFichaId] = useState('')
  const [nome, setNome] = useState('')
  const [unidade, setUnidade] = useState<TipoDeIndicador>(UNIDADE_MANUAL_PADRAO)
  const [alvo, setAlvo] = useState('')
  const [observacao, setObservacao] = useState('')
  const [erros, setErros] = useState<Partial<Record<'pessoa' | 'nome' | 'alvo', string>>>({})
  const [erroGeral, setErroGeral] = useState<string | null>(null)
  const [salvando, setSalvando] = useState(false)

  const salvar = async () => {
    const r = corpoDaAcao({ fichaId, nome, unidade, alvo, observacao }, kpiId, podeValores)
    if ('erro' in r) {
      setErros({ [r.campo]: r.erro })
      return
    }
    setErros({})
    setSalvando(true)
    setErroGeral(null)
    try {
      await chamar(`v1/metas-de-pessoa/${mes}`, { method: 'POST', body: JSON.stringify(r.corpo) })
      aoSalvo('Ação criada.')
    } catch (x) {
      setErroGeral(x instanceof ErroDaApi ? x.message : 'Não consegui criar a ação. Confira a conexão.')
    } finally {
      setSalvando(false)
    }
  }

  return (
    <PainelLateral titulo="Nova ação com meta" aoFechar={aoFechar} aoSalvar={() => void salvar()} salvando={salvando}>
      <p className="nota" style={{ margin: 0 }}>
        Ligada a <strong>{kpiNome}</strong> · {rotuloDoMes(mes)}
      </p>
      <label className="campo">
        Pessoa
        <select
          value={fichaId}
          aria-invalid={erros.pessoa !== undefined}
          aria-describedby={`${id}-pessoa`}
          onChange={(e) => setFichaId(e.target.value)}
        >
          <option value="">Escolha…</option>
          {pessoas.map((p) => (
            <option key={p.fichaId} value={p.fichaId}>
              {p.nome}
            </option>
          ))}
        </select>
        <ErroDoCampo id={`${id}-pessoa`} mensagem={erros.pessoa} />
      </label>
      <label className="campo">
        Ação
        <input
          value={nome}
          maxLength={60}
          placeholder="Ex.: Oferecer o pacote de retorno"
          aria-invalid={erros.nome !== undefined}
          aria-describedby={`${id}-nome`}
          onChange={(e) => setNome(e.target.value)}
        />
        <ErroDoCampo id={`${id}-nome`} mensagem={erros.nome} />
      </label>
      <CampoDaUnidade
        unidade={unidade}
        podeValores={podeValores}
        aoMudar={(u) => {
          setUnidade(u)
          setAlvo('')
        }}
      />
      <label className="campo">
        Alvo <small>{rotuloDaEscala(unidade)}</small>
        <input
          value={alvo}
          type="text"
          inputMode={unidade === 'valor' ? 'decimal' : 'numeric'}
          className="num"
          placeholder={unidade === 'valor' ? 'Ex.: 2.000,00' : unidade === 'pct' ? 'Ex.: 90' : 'Ex.: 20'}
          aria-invalid={erros.alvo !== undefined}
          aria-describedby={`${id}-alvo`}
          onChange={(e) => setAlvo(e.target.value)}
        />
        <ErroDoCampo id={`${id}-alvo`} mensagem={erros.alvo} />
      </label>
      {podeValores ? <CampoDaObservacao valor={observacao} aoMudar={setObservacao} /> : null}
      {erroGeral === null ? null : (
        <p className="erro" role="alert">
          {erroGeral}
        </p>
      )}
    </PainelLateral>
  )
}
