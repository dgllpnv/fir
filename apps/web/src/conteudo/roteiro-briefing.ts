/**
 * O roteiro de briefing mora em `packages/domain/src/briefing/roteiro.ts`:
 * o servidor também precisa dele para validar as respostas gravadas e
 * calcular o Mapa de Maturidade. Este arquivo só mantém o caminho de import
 * que as telas do roteiro e do ensaio já usam.
 */
export {
  blocosDoPrograma,
  NOTAS_DE_EXEMPLO,
  PILARES_DO_MAPA,
  PROGRAMAS,
  RESPOSTAS_DE_EXEMPLO,
  ROTEIRO,
  SIM_NAO,
  VERSAO_DO_ROTEIRO,
  type BlocoDoRoteiro,
  type CampoDoCadastro,
  type Pergunta,
  type PilarDoMapa,
  type Programa,
  type TipoDePergunta,
} from '@fir/domain'
