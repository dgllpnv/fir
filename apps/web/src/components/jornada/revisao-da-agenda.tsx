'use client'

import type {
  CartaoEmRevisaoDecidido,
  CartoesEmRevisaoDaAgenda,
  ForaDoFiltroDaAgenda,
  ForaDoFiltroDecidido,
} from '@fir/contracts'
import { useState } from 'react'
import { chamar, ErroDaApi } from '@/lib/api'
import { useDados } from '@/lib/dados'
import { validarMotivoDeSuporte } from '@/lib/motivo-de-suporte'
import {
  type Decisao,
  type QualLista,
  caminhoDaDecisao,
  corpoDaDecisao,
  foraDoFiltroSemRepetir,
  quandoDoCartao,
  quemDoCartao,
  recadoDaDecisao,
} from '@/lib/revisao-da-agenda'
import { CampoDeMotivoDeSuporte, useEhSuporte } from '../campo-de-motivo-de-suporte'
import { Dica } from '../dica'
import { ConfirmarExclusao } from '../painel-de-edicao'

/**
 * **As duas listas da agenda do MedX que pedem uma decisão da recepção**
 * (spec `medx-o-que-e-desta-clinica` R5, LG-7 e NG-7 b; ticket T6d):
 *
 *  - **Saíram do filtro da agenda** — consultas futuras que deixaram de vir da
 *    agenda do MedX desta clínica, com o cartão ainda aberto. "Manter sem
 *    agenda" ou "Excluir".
 *  - **Cartões para revisar** — cartões que vieram de uma configuração do MedX
 *    que o suporte marcou como errada. "Manter" ou "Excluir".
 *
 * Quem mostra decide com `temPerm(…, 'jornada')`, a mesma chave das rotas. A
 * tela não mostra setor, id do MedX nem nada de outra clínica: o servidor não
 * manda. Vazias, as duas listas não ocupam espaço — é uma proposta, não uma
 * tela. Excluir é a exclusão de sempre (a mesma confirmação do cartão); se o
 * servidor recusa (403), a mensagem dele aparece na linha.
 */
export function RevisaoDaAgenda({
  avisar,
  aoDecidir,
}: {
  avisar: (recado: string) => void
  /** A tela em volta recarrega (o cartão pode estar na lista do dia). */
  aoDecidir?: () => void
}) {
  const revisao = useDados<CartoesEmRevisaoDaAgenda>('v1/agenda-externa/cartoes-em-revisao')
  const fora = useDados<ForaDoFiltroDaAgenda>('v1/agenda-externa/fora-do-filtro')
  const suporte = useEhSuporte()

  const erro = revisao.erro ?? fora.erro
  if (erro !== null) {
    return (
      <div className="grupo">
        <p className="erro" role="alert">
          Não consegui ler as consultas da agenda do MedX que esperam decisão: {erro}
        </p>
        <div className="botoes">
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              revisao.recarregar()
              fora.recarregar()
            }}
          >
            Tentar de novo
          </button>
        </div>
      </div>
    )
  }
  if (revisao.dados === null || fora.dados === null) return null

  const cartoes = revisao.dados.cartoes
  const consultas = foraDoFiltroSemRepetir(cartoes, fora.dados.consultas)

  const depois = (r: string) => {
    revisao.recarregar()
    fora.recarregar()
    aoDecidir?.()
    avisar(r)
  }

  return (
    <>
      {consultas.length === 0 ? null : (
        <div className="grupo atencao">
          <h3>
            Saíram do filtro da agenda<span className="contador atraso">{consultas.length}</span>
          </h3>
          <Dica
            rotulo="Por que estas consultas saíram do filtro da agenda"
            titulo={<p className="nota">Não vêm mais da agenda do MedX desta clínica. O cartão continua aberto.</p>}
          >
            <p>
              A configuração da agenda do MedX desta clínica mudou, e estas consultas deixaram de
              vir dela. Nada foi apagado. <b>Manter sem agenda</b>: o cartão fica como está e deixa
              de seguir o MedX (confirmar, remarcar e concluir passam a ser só aqui).{' '}
              <b>Excluir</b>: o cartão sai das listas, como na exclusão de sempre. Sem decisão, a
              consulta sai desta lista quando a data passa.
            </p>
          </Dica>
          <Linhas lista="fora-do-filtro" itens={consultas} suporte={suporte} depois={depois} />
        </div>
      )}
      {cartoes.length === 0 ? null : (
        <div className="grupo atencao">
          <h3>
            Cartões para revisar<span className="contador atraso">{cartoes.length}</span>
          </h3>
          <Dica
            rotulo="Por que estes cartões estão em revisão"
            titulo={<p className="nota">Vieram de uma configuração do MedX que estava errada.</p>}
          >
            <p>
              O suporte da Firmare corrigiu a configuração do MedX desta clínica, e estes cartões
              abertos vieram da configuração antiga. Confira cada um: <b>Manter</b> se a consulta é
              mesmo desta clínica; <b>Excluir</b> se não é. Nada sai sozinho.
            </p>
          </Dica>
          <Linhas lista="revisao" itens={cartoes} suporte={suporte} depois={depois} />
        </div>
      )}
    </>
  )
}

type Item = { tarefaId: string; descricao: string; pacienteNome: string | null; dia: string; hora: string | null }

function Linhas({
  lista,
  itens,
  suporte,
  depois,
}: {
  lista: QualLista
  itens: readonly Item[]
  suporte: boolean
  depois: (recado: string) => void
}) {
  // Um de cada vez: a pergunta (excluir, ou o motivo do suporte) abre embaixo da linha.
  const [aberto, setAberto] = useState<{ tarefaId: string; decisao: Decisao } | null>(null)
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [erro, setErro] = useState<{ tarefaId: string; texto: string } | null>(null)
  const [motivo, setMotivo] = useState('')

  async function decidir(item: Item, decisao: Decisao, comMotivo?: string) {
    setErro(null)
    setOcupado(item.tarefaId)
    try {
      await chamar<CartaoEmRevisaoDecidido | ForaDoFiltroDecidido>(caminhoDaDecisao(lista, item.tarefaId), {
        method: 'PUT',
        body: JSON.stringify(corpoDaDecisao(decisao, comMotivo)),
      })
      setAberto(null)
      setMotivo('')
      depois(recadoDaDecisao(lista, decisao, quemDoCartao(item)))
    } catch (x) {
      setErro({ tarefaId: item.tarefaId, texto: x instanceof ErroDaApi ? x.message : 'Sem conexão com o servidor.' })
    } finally {
      setOcupado(null)
    }
  }

  const rotuloManter = lista === 'fora-do-filtro' ? 'Manter sem agenda' : 'Manter'

  return (
    <div className="linhas">
      {itens.map((item) => {
        const quem = quemDoCartao(item)
        const esta = aberto?.tarefaId === item.tarefaId ? aberto : null
        return (
          <div key={item.tarefaId}>
            <div className="linha" style={{ flexWrap: 'wrap' }}>
              <div className="info" style={{ minWidth: 190 }}>
                <b>{quem}</b>
                <small>
                  {item.pacienteNome === null ? null : <>{item.descricao} · </>}
                  <span className="num">{quandoDoCartao(item)}</span>
                </small>
              </div>
              <div className="botoes">
                <button
                  type="button"
                  className="btn ghost"
                  disabled={ocupado !== null}
                  aria-label={`${rotuloManter}: ${quem}, ${quandoDoCartao(item)}`}
                  onClick={() =>
                    suporte ? setAberto({ tarefaId: item.tarefaId, decisao: 'manter' }) : void decidir(item, 'manter')
                  }
                >
                  {ocupado === item.tarefaId && esta === null ? 'Gravando…' : rotuloManter}
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  disabled={ocupado !== null}
                  aria-label={`Excluir: ${quem}, ${quandoDoCartao(item)}`}
                  onClick={() => {
                    setErro(null)
                    setAberto({ tarefaId: item.tarefaId, decisao: 'excluir' })
                  }}
                >
                  Excluir
                </button>
              </div>
            </div>
            {erro?.tarefaId === item.tarefaId ? (
              <p className="erro" role="alert" style={{ padding: '0 12px 10px' }}>
                {erro.texto}
              </p>
            ) : null}
            {esta?.decisao === 'excluir' ? (
              <ConfirmarExclusao
                tarefaId={item.tarefaId}
                oque={`o cartão de ${quem}`}
                ocupado={ocupado !== null}
                aoConfirmar={(m) => void decidir(item, 'excluir', m)}
                aoDesistir={() => setAberto(null)}
              />
            ) : esta?.decisao === 'manter' ? (
              <div role="group" aria-label={`${rotuloManter}: ${quem}`} style={{ display: 'grid', gap: 8, padding: '0 12px 12px' }}>
                <CampoDeMotivoDeSuporte valor={motivo} aoMudar={setMotivo} />
                <div className="botoes">
                  <button
                    type="button"
                    className="btn"
                    disabled={ocupado !== null || !validarMotivoDeSuporte(motivo).ok}
                    onClick={() => void decidir(item, 'manter', motivo.trim())}
                  >
                    {rotuloManter}
                  </button>
                  <button type="button" className="btn ghost" onClick={() => setAberto(null)}>
                    Não
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
