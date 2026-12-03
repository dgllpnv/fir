'use client'

import type {
  CatalogoDoMedxNoPainel,
  ClinicaNaLista,
  EscolhaDoMedxGravada,
  EscolhaMarcadaComoErrada,
  IntegracaoNoPainel,
} from '@fir/contracts'
import { diaCivil, motivoDaSugestao } from '@fir/domain'
import { useEffect, useState } from 'react'
import { Carregando } from '@/components/estados'
import { Dica } from '@/components/dica'
import { chamar, ErroDaApi } from '@/lib/api'
import type { Estado } from '@/lib/dados'
import { quandoNaClinica } from '../../../atividades/rotulos'
import {
  avisoDoSetorDaConta,
  consultasDoSetor,
  corpoDaEscolha,
  ehTroca,
  opcaoDaUnidade,
  rotuloDoSetor,
  setorNoLugarDoVazio,
  setorSemConsultas,
  setorSugerido,
} from './escolha'

/**
 * Os passos 4, 5 e 6 da tela de Integrações (spec
 * `medx-o-que-e-desta-clinica`, "O fluxo"; ticket T6): qual clínica do MedX é
 * esta, o setor da agenda e a autorização do titular da conta.
 *
 * **Unidade e setor são gravados JUNTOS, num `PUT` só.** O servidor apaga o
 * instantâneo do teste assim que uma escolha é gravada (R9): gravar a unidade
 * e depois o setor exigiria um segundo teste no meio. Por isso a sugestão do
 * setor só PRÉ-SELECIONA, e nada é gravado até "Gravar a escolha".
 */

/** O dia de hoje no fuso da clínica (AAAA-MM-DD), só para pré-preencher o campo de data; o servidor confere. */
const hojeNaClinica = (fuso: string): string => diaCivil(new Date(), fuso)

const mensagem = (x: unknown): string => (x instanceof ErroDaApi ? x.message : 'Sem conexão com o servidor.')

type Comum = {
  clinica: ClinicaNaLista
  d: IntegracaoNoPainel
  base: string
  aoMudar: (i: IntegracaoNoPainel) => void
  avisar: (recado: string) => void
}

/** A escolha gravada agora, em uma linha. Visível sem abrir nada. */
function EscolhaAtual({ clinica, d }: { clinica: ClinicaNaLista; d: IntegracaoNoPainel }) {
  const e = d.escolha
  if (e === null) return null
  return (
    <dl className="superadmin-dados">
      <dt>Clínica do MedX</dt>
      <dd>{e.unidade === null ? 'nenhuma' : [e.unidade.nome, e.unidade.cidade].filter(Boolean).join(' · ')}</dd>
      <dt>Setor da agenda</dt>
      <dd>{e.setor === null ? 'nenhum' : e.setor.nome}</dd>
      <dt>Desde</dt>
      <dd className="num">{quandoNaClinica(e.escolhidaEm, clinica.fuso)}</dd>
    </dl>
  )
}

/** Passos 4 e 5 — qual clínica do MedX é esta, e o setor da agenda. */
export function EscolhaDoMedx({
  catalogo,
  aoMarcarErrada,
  ...p
}: Comum & { catalogo: Estado<CatalogoDoMedxNoPainel>; aoMarcarErrada: () => void }) {
  const { clinica, d, base, avisar } = p
  const c = catalogo.dados
  const temLista = c !== null && c.testadoEm !== null
  // Aqui, e não no formulário: gravada a escolha, a lista do teste sai e o
  // formulário some — e a pergunta sobre a escolha anterior precisa ficar.
  const [anterior, setAnterior] = useState<EscolhaDoMedxGravada['escolhaAnterior']>(null)

  return (
    <>
      <div className="superadmin-secao" id="passo-4">
        <h3>4. Qual clínica do MedX é esta?</h3>
        <Dica
          rotulo="Por que escolher a clínica do MedX"
          titulo={<p className="nota">Escolha uma. A FIR lê só ela.</p>}
        >
          <p>
            Uma conta do MedX pode ter várias clínicas. A FIR lê o faturamento só da clínica do MedX
            escolhida aqui, e a agenda só do setor escolhido no passo 5. A que já é de outra clínica
            do grupo aparece bloqueada, para nada ser contado duas vezes.
          </p>
        </Dica>
        <EscolhaAtual clinica={clinica} d={d} />
        {d.estado !== 'ok' ? (
          <p className="nota">A lista das clínicas do MedX aparece depois do teste de conexão verde.</p>
        ) : catalogo.erro !== null ? (
          <div className="botoes">
            <p className="erro-do-painel" role="alert">
              {catalogo.erro}
            </p>
            <button type="button" className="btn ghost" onClick={catalogo.recarregar}>
              Tentar de novo
            </button>
          </div>
        ) : c === null ? (
          <Carregando linhas={3} fino />
        ) : !temLista ? (
          <p className="nota">
            {d.escolha === null
              ? 'A lista do último teste venceu (ela vale 24 horas). Use Testar conexão de novo para escolher.'
              : 'Para trocar, use Testar conexão de novo: a lista do teste sai quando a escolha é gravada, e vale 24 horas.'}
          </p>
        ) : null}
      </div>
      {d.estado === 'ok' && temLista ? <FormularioDaEscolha {...p} catalogo={c} aoGravar={setAnterior} /> : null}
      {/* Sem cartão aberto, marcar a anterior como errada não muda nada: a pergunta não aparece. */}
      {anterior === null || anterior.cartoesAbertos === 0 ? null : (
        <MarcarComoErrada
          base={base}
          clinica={clinica}
          anterior={anterior}
          avisar={avisar}
          aoFechar={() => setAnterior(null)}
          aoMarcar={aoMarcarErrada}
        />
      )}
    </>
  )
}

function FormularioDaEscolha({
  catalogo,
  clinica,
  d,
  base,
  aoMudar,
  avisar,
  aoGravar,
}: Comum & {
  catalogo: CatalogoDoMedxNoPainel
  aoGravar: (anterior: EscolhaDoMedxGravada['escolhaAnterior']) => void
}) {
  // O setor ligado que não traz consultas (o caso do Dr. Alyson): aparece
  // marcado na lista e, se a conta tem só um outro setor, ele já vem sugerido.
  const setorVazioId = setorSemConsultas(d.agenda) ? (d.escolha?.setor?.id ?? null) : null
  const noLugarDoVazio = setorNoLugarDoVazio(catalogo, setorVazioId)
  const [unidadeId, setUnidadeId] = useState<string | null>(d.escolha?.unidade?.id ?? null)
  const [setorId, setSetorId] = useState<string>(noLugarDoVazio?.id ?? d.escolha?.setor?.id ?? '')
  const [setorFoiSugerido, setSetorFoiSugerido] = useState(false)
  const [trocaDoVazio, setTrocaDoVazio] = useState(noLugarDoVazio !== null)
  // A troca pede a confirmação do titular (R7): já vem com o nome dele, da
  // autorização do passo 6, e com o dia de hoje na clínica. Dá para mudar.
  const [confirmadaPor, setConfirmadaPor] = useState(d.autorizacaoDoTitular?.titularNome ?? '')
  const [confirmadaEm, setConfirmadaEm] = useState(() => hojeNaClinica(clinica.fuso))
  const [erro, setErro] = useState('')
  const [enviando, setEnviando] = useState(false)

  const setor = setorId === '' ? null : setorId
  const troca = ehTroca(d.escolha, unidadeId, setor)
  const unidade = catalogo.unidades.find((u) => u.id === unidadeId) ?? null
  const trocaDeUnidade =
    troca && d.escolha?.unidade != null && unidade !== null && d.escolha.unidade.id !== unidade.id
  const sugestaoAtiva = setorFoiSugerido && setor !== null
  const setorEscolhido = catalogo.setores.find((s) => s.id === setor) ?? null
  const nomeDoSetor = setorEscolhido?.nome ?? null
  const avisoDaConta = avisoDoSetorDaConta(catalogo, unidadeId, setor)

  function marcarUnidade(id: string) {
    setUnidadeId(id)
    setErro('')
    if (trocaDoVazio) return
    // A sugestão só preenche o que a pessoa ainda não escolheu, e nunca grava.
    const s = setorSugerido(catalogo, id)
    if (setorId === '' || setorFoiSugerido) {
      setSetorId(s?.id ?? '')
      setSetorFoiSugerido(s !== null)
    }
  }

  async function gravar(e: React.FormEvent) {
    e.preventDefault()
    setErro('')
    setEnviando(true)
    try {
      const r = await chamar<EscolhaDoMedxGravada>(`${base}/escolha`, {
        method: 'PUT',
        body: JSON.stringify(corpoDaEscolha(d.escolha, unidadeId, setor, { confirmadaPor, confirmadaEm })),
      })
      aoMudar(r.integracao)
      aoGravar(r.escolhaAnterior)
      avisar(r.avisoDasMetas ?? `Escolha do MedX gravada em ${clinica.codigo}.`)
    } catch (x) {
      setErro(mensagem(x))
    } finally {
      setEnviando(false)
    }
  }

  return (
    <form className="superadmin-secao" onSubmit={gravar}>
      <fieldset className="superadmin-campo-radios">
        <legend>
          Clínicas do MedX nesta chave · testada em{' '}
          <span className="num">{quandoNaClinica(catalogo.testadoEm ?? '', clinica.fuso)}</span>
        </legend>
        {catalogo.unidades.length === 0 ? (
          <p className="nota">A chave não alcança nenhuma clínica do MedX. Confira o usuário no MedX.</p>
        ) : (
          catalogo.unidades.map((u) => {
            const o = opcaoDaUnidade(u)
            return (
              <label key={u.id}>
                <input
                  type="radio"
                  name="unidade-do-medx"
                  checked={unidadeId === u.id}
                  disabled={o.bloqueada}
                  onChange={() => marcarUnidade(u.id)}
                />
                <span>
                  {u.nome}
                  {o.detalhe === '' ? null : <small>{o.detalhe}</small>}
                </span>
              </label>
            )
          })
        )}
      </fieldset>

      <h3 id="passo-5">5. Setor da agenda</h3>
      <p className="nota">
        O MedX não separa a agenda por clínica: a FIR lê só o setor escolhido aqui. Escolha o setor
        em que a recepção marca as consultas desta clínica. Sem setor, a agenda não liga.
      </p>
      <label className="campo">
        Setor da agenda
        <select
          value={setorId}
          onChange={(e) => {
            setSetorId(e.target.value)
            setSetorFoiSugerido(false)
            setTrocaDoVazio(false)
          }}
        >
          <option value="">Nenhum (a agenda não liga)</option>
          {catalogo.setores.map((s) => (
            <option key={s.id} value={s.id}>
              {rotuloDoSetor(s, setorVazioId)}
            </option>
          ))}
        </select>
        {trocaDoVazio && noLugarDoVazio !== null ? (
          <small>
            O setor ligado não trouxe nenhuma consulta. Sugerimos <b>{noLugarDoVazio.nome}</b>
            {consultasDoSetor(noLugarDoVazio) === '' ? ', o outro setor desta conta do MedX' : `, com ${consultasDoSetor(noLugarDoVazio)}`}.
            Confira e grave.
          </small>
        ) : sugestaoAtiva ? (
          <small>
            {unidade !== null && setorEscolhido !== null && motivoDaSugestao(unidade.nome, setorEscolhido) === 'consultas' ? (
              <>
                Sugerimos <b>{nomeDoSetor}</b>: é o único setor desta conta do MedX com consultas
                {(setorEscolhido === null ? '' : consultasDoSetor(setorEscolhido)) === '' ? '' : ` (${(setorEscolhido === null ? '' : consultasDoSetor(setorEscolhido))})`}. Confira se é desta clínica.
              </>
            ) : (
              <>
                Achamos o setor <b>{nomeDoSetor}</b> pelo nome da clínica do MedX
                {(setorEscolhido === null ? '' : consultasDoSetor(setorEscolhido)) === ''
                  ? '. Confira no MedX se as consultas desta clínica são marcadas nele: um setor com o nome certo pode estar vazio.'
                  : `, com ${(setorEscolhido === null ? '' : consultasDoSetor(setorEscolhido))}. Confira e grave.`}
              </>
            )}
          </small>
        ) : unidade !== null && setor === null ? (
          <small>
            Não achamos um só setor com o nome “{unidade.nome}”. Escolha o setor desta clínica.
          </small>
        ) : null}
      </label>

      {avisoDaConta === null ? null : (
        <p className="superadmin-aviso" role="note">
          {avisoDaConta}
        </p>
      )}

      {trocaDeUnidade && unidade !== null ? (
        <p className="superadmin-aviso" role="note">
          As metas medidas pelo MedX serão recalculadas com {unidade.nome}. Meses anteriores podem mudar.
        </p>
      ) : null}

      {troca ? (
        <div className="superadmin-aviso" role="group" aria-label="Confirmação do titular">
          <b>Trocar a escolha exige a confirmação do titular da conta do MedX.</b>
          <p className="nota">Confira o nome de quem autorizou a troca e o dia. Já vem preenchido com o titular do passo 6.</p>
          <label className="campo">
            Quem confirmou pelo titular
            <input
              value={confirmadaPor}
              maxLength={200}
              onChange={(e) => setConfirmadaPor(e.target.value)}
              required
            />
          </label>
          <label className="campo">
            Dia da confirmação
            <input type="date" value={confirmadaEm} onChange={(e) => setConfirmadaEm(e.target.value)} required />
          </label>
        </div>
      ) : null}

      <p role="alert" aria-live="polite" className="erro-do-painel">
        {erro}
      </p>
      <div className="botoes">
        <button
          type="submit"
          className="btn"
          disabled={enviando || (unidadeId === null && setor === null)}
        >
          {enviando ? 'Gravando…' : `Gravar a escolha de ${clinica.codigo}`}
        </button>
      </div>

    </form>
  )
}

/**
 * "Marcar escolha como errada" (LG-7): logo depois de uma troca, para a
 * escolha que saiu. Os cartões abertos que vieram dela vão para a revisão da
 * clínica, que decide excluir ou manter — nada some sozinho (regra 27).
 */
function MarcarComoErrada({
  base,
  clinica,
  anterior,
  avisar,
  aoFechar,
  aoMarcar,
}: {
  base: string
  clinica: ClinicaNaLista
  anterior: NonNullable<EscolhaDoMedxGravada['escolhaAnterior']>
  avisar: (recado: string) => void
  aoFechar: () => void
  aoMarcar: () => void
}) {
  const [motivo, setMotivo] = useState('')
  const [erro, setErro] = useState('')
  const [enviando, setEnviando] = useState(false)

  async function marcar() {
    setErro('')
    setEnviando(true)
    try {
      const r = await chamar<EscolhaMarcadaComoErrada>(`${base}/escolhas/${encodeURIComponent(anterior.escolhaId)}/errada`, {
        method: 'PUT',
        body: JSON.stringify({ motivo: motivo.trim() }),
      })
      avisar(
        r.cartoesEmRevisao === 1
          ? `Escolha anterior marcada como errada. 1 cartão foi para a revisão de ${clinica.codigo}.`
          : `Escolha anterior marcada como errada. ${r.cartoesEmRevisao} cartões foram para a revisão de ${clinica.codigo}.`,
      )
      aoFechar()
      aoMarcar()
    } catch (x) {
      setErro(mensagem(x))
    } finally {
      setEnviando(false)
    }
  }

  return (
    <div className="superadmin-secao">
    <div className="superadmin-aviso" role="group" aria-label="A escolha anterior">
      <b>
        A escolha anterior trouxe <span className="num">{anterior.cartoesAbertos}</span>{' '}
        {anterior.cartoesAbertos === 1 ? 'cartão aberto' : 'cartões abertos'}.
      </b>
      <p className="nota">
        Se ela estava errada, marque-a: os cartões abertos dela vão para a revisão da clínica, que
        decide excluir ou manter. Se estava certa, deixe como está.
      </p>
      <label className="campo">
        Por que a escolha anterior estava errada
        <input value={motivo} maxLength={300} onChange={(e) => setMotivo(e.target.value)} />
      </label>
      <p role="alert" aria-live="polite" className="erro-do-painel">
        {erro}
      </p>
      <div className="botoes">
        <button
          type="button"
          className="btn"
          disabled={enviando || motivo.trim() === ''}
          onClick={() => void marcar()}
        >
          {enviando ? 'Marcando…' : 'Marcar a anterior como errada'}
        </button>
        <button type="button" className="btn ghost" onClick={aoFechar}>
          Estava certa
        </button>
      </div>
    </div>
    </div>
  )
}

/** Passo 6 — a autorização do titular da conta do MedX (R7). Só depois do teste verde. */
export function AutorizacaoDoTitular({ clinica, d, base, aoMudar, avisar }: Comum) {
  const a = d.autorizacaoDoTitular
  const valeAgora = a !== null && a.daContaAtual
  const [aberto, setAberto] = useState(!valeAgora)
  const [form, setForm] = useState({
    titularNome: a?.titularNome ?? '',
    assinadaPor: a?.assinadaPor ?? '',
    assinadaEm: '',
    versao: '',
  })
  const [erro, setErro] = useState('')
  const [enviando, setEnviando] = useState(false)

  // A conta mudou no servidor (teste noutra conta, saída do grupo): pede de novo.
  useEffect(() => {
    if (!valeAgora) setAberto(true)
  }, [valeAgora])

  async function salvar(e: React.FormEvent) {
    e.preventDefault()
    setErro('')
    setEnviando(true)
    try {
      const r = await chamar<IntegracaoNoPainel>(`${base}/autorizacao`, { method: 'PUT', body: JSON.stringify(form) })
      aoMudar(r)
      setAberto(false)
      avisar(`Autorização do titular registrada em ${clinica.codigo}.`)
    } catch (x) {
      setErro(mensagem(x))
    } finally {
      setEnviando(false)
    }
  }

  return (
    <div className="superadmin-secao" id="passo-6">
      <h3>6. Autorização do titular da conta do MedX</h3>
      <Dica
        rotulo="O que a autorização do titular registra"
        titulo={<p className="nota">O titular autoriza o uso da conta nesta clínica.</p>}
      >
        <p>
          O titular da conta do MedX autoriza o uso da conta nesta clínica, restrito à clínica do
          MedX e ao setor escolhidos. Registre só o nome dele, nunca o documento. A autorização vale
          para a conta do último teste: se a chave cair noutra conta, ela precisa ser registrada de
          novo. Trocar a escolha depois exige a confirmação do titular.
        </p>
      </Dica>
      {a === null ? (
        <p className="nota">Sem a autorização do titular, nem a agenda nem o faturamento ligam.</p>
      ) : (
        <>
          <div className="pills">
            {valeAgora ? (
              <span className="pill bom">vale para a conta atual</span>
            ) : (
              <span className="pill alerta">de outra conta: registre de novo</span>
            )}
          </div>
          <dl className="superadmin-dados">
            <dt>Titular</dt>
            <dd>{a.titularNome}</dd>
            <dt>Assinada por</dt>
            <dd>{a.assinadaPor}</dd>
            <dt>Em</dt>
            <dd className="num">{a.assinadaEm.split('-').reverse().join('/')}</dd>
            <dt>Versão</dt>
            <dd>{a.versao}</dd>
          </dl>
        </>
      )}
      {d.estado !== 'ok' ? (
        <p className="nota">A autorização é registrada depois do teste de conexão verde: ela fica presa à conta que o teste encontrou.</p>
      ) : aberto ? (
        <form className="superadmin-form-largo" onSubmit={salvar}>
          <label className="campo">
            Nome do titular da conta do MedX
            <input
              value={form.titularNome}
              maxLength={200}
              onChange={(e) => setForm({ ...form, titularNome: e.target.value })}
              required
            />
          </label>
          <label className="campo">
            Quem assinou pelo titular
            <input
              value={form.assinadaPor}
              maxLength={200}
              onChange={(e) => setForm({ ...form, assinadaPor: e.target.value })}
              required
            />
          </label>
          <label className="campo">
            Data da assinatura
            <input type="date" value={form.assinadaEm} onChange={(e) => setForm({ ...form, assinadaEm: e.target.value })} required />
          </label>
          <label className="campo">
            Versão do termo
            <input
              value={form.versao}
              maxLength={50}
              onChange={(e) => setForm({ ...form, versao: e.target.value })}
              required
            />
          </label>
          <p role="alert" aria-live="polite" className="erro-do-painel">
            {erro}
          </p>
          <div className="botoes">
            <button type="submit" className="btn" disabled={enviando}>
              {enviando ? 'Registrando…' : `Registrar a autorização de ${clinica.codigo}`}
            </button>
            {valeAgora ? (
              <button type="button" className="btn ghost" onClick={() => setAberto(false)}>
                Cancelar
              </button>
            ) : null}
          </div>
        </form>
      ) : (
        <div className="botoes">
          <button type="button" className="link" onClick={() => setAberto(true)}>
            Registrar outra versão da autorização
          </button>
        </div>
      )}
    </div>
  )
}
