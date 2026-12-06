import { temPerm } from '@fir/domain'
import { TelaNovaTarefa } from '@/components/tela-nova-tarefa'
import { sessaoAtual } from '@/lib/sessao'

/**
 * `/nova` — criar tarefa em dois toques.
 *
 * Página de SERVIDOR: resolve a sessão e passa adiante.
 *
 * **Não decide mais por permissão** — decisão D-7. Antes, quem não tinha
 * `pacientes` não via o modo "Vinculada a paciente", porque a busca terminaria
 * num 403. Hoje a busca tem rota própria, estreita, que não exige a permissão:
 * quem atende o balcão vincula a tarefa à paciente certa sem ganhar acesso ao
 * financeiro dela. Criar tarefa solta e vincular depois gerava retrabalho e
 * tarefa órfã — que é exatamente o que suja o funil.
 *
 * Os três parâmetros de URL vêm dos atalhos: "Criar tarefa" do aniversariante
 * em Hoje e "Nova tarefa para…" na ficha da paciente.
 */
const ehUuid = (v: string | undefined): boolean =>
  v !== undefined && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)

export default async function Nova({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { minhaPessoaId, perfis, quem } = await sessaoAtual()
  const p = await searchParams
  const texto = (chave: string): string | undefined => {
    const v = p[chave]
    return typeof v === 'string' && v !== '' ? v : undefined
  }

  return (
    <TelaNovaTarefa
      eu={minhaPessoaId}
      podeValores={temPerm(quem, perfis, 'valores')}
      podePacientes={temPerm(quem, perfis, 'pacientes')}
      // O servidor recusa pagamento sem `receber` (F6); a tela não oferece o bloco.
      podeReceber={temPerm(quem, perfis, 'receber')}
      // "Orçamento enviado" só aparece para quem pode registrar orçamento (rota exige `jornada`).
      podeJornada={temPerm(quem, perfis, 'jornada')}
      inicial={{
        ...(texto('pacienteId') === undefined ? {} : { pacienteId: texto('pacienteId')! }),
        ...(texto('tipo') === undefined ? {} : { tipo: texto('tipo')! }),
        ...(texto('descricao') === undefined ? {} : { descricao: texto('descricao')! }),
        // "Nova tarefa nesta campanha" (detalhe da campanha): pré-seleciona a
        // campanha, e `voltar=campanha` devolve a pessoa a ela depois de criar.
        ...(texto('campanhaId') === undefined ? {} : { campanhaId: texto('campanhaId')! }),
        ...(texto('voltar') === 'campanha' ? { voltarParaCampanha: true } : {}),
        // "Concluir e criar nova": só um uuid passa; o servidor ainda confere se a origem vale.
        ...(ehUuid(texto('origem')) ? { tarefaOrigemId: texto('origem')! } : {}),
      }}
    />
  )
}
