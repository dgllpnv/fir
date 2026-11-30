import { PILARES_DO_MAPA } from '@/conteudo/roteiro-briefing'

/**
 * O MAPA DE MATURIDADE NÃO É MONTADO NO ENSAIO.
 *
 * No protótipo o botão "Mapa de Maturidade" do ensaio abre o relatório
 * (`vRelatorio`, L2286–2318). Aqui ele abre esta tela, que diz onde o Mapa
 * está: no briefing gravado, aberto pela ficha da cliente (decisão do dono,
 * 30/11/2026). O ensaio continua sem salvar nada e sem cálculo nenhum de
 * índice, e este componente não recebe as respostas.
 *
 * O botão continua no lugar em que a equipe o procura: sumido, vira pergunta
 * para o suporte; à vista e explicado, a resposta já está na tela.
 */
export function MapaEmBreve({ voltar }: { voltar: () => void }) {
  return (
    <div className="brief-mapa-breve">
      <button type="button" className="link brief-voltar" onClick={voltar}>
        ← Voltar ao ensaio
      </button>
      <div className="eyebrow">Ensaio · programa Gestão</div>
      <h1 className="titulo">Mapa de Maturidade</h1>
      <div className="brief-vazio" role="status">
        <h2>O Mapa fica no briefing gravado</h2>
        <p>
          O Mapa de Maturidade é montado com as respostas da cliente, no briefing gravado. Para abrir, entre na ficha
          da cliente, aba Briefing, e inicie o briefing do programa Gestão.
        </p>
        <p>
          O ensaio continua sem salvar nada, e por isso não monta o Mapa. Use-o para treinar as perguntas dos cinco
          pilares. Elas são as mesmas que formam o Mapa:
        </p>
        <ul className="brief-pilares-lista">
          {PILARES_DO_MAPA.map((p) => (
            <li key={p.id}>{p.nome}</li>
          ))}
        </ul>
        <p className="brief-secao-nota">Suas respostas do ensaio continuam lá, do jeito que você deixou.</p>
      </div>
      <div className="brief-acoes">
        <button type="button" className="btn" onClick={voltar}>
          Voltar ao ensaio
        </button>
      </div>
    </div>
  )
}
