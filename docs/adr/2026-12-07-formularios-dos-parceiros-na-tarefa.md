# Formulários dos parceiros na tarefa (W3)

**Data:** 2026-12-07 · **Estado:** aceita · **Migration:** nenhuma

## Contexto

Pedido da diretoria da Firmare (vídeo de 07/12, Carteira › Rotina da equipe): na tarefa semanal "Enviar os formulários semanais aos parceiros", cada frente (financeiro, comercial, tráfego pago, marketing) deve mostrar **se o parceiro já respondeu o formulário da semana**, com a hora da última leitura. Ao lado de cada uma, o **WhatsApp do parceiro com a mensagem pronta**, para cobrar quem não respondeu. A versão anterior fazia isso. A nossa mostrava só caixas para marcar à mão, e ninguém as marcou desde a saída de quem cuidava disso (0 de 24 frentes nas tarefas de 04/12 e 11/12).

As peças já existiam, separadas:
- a leitura das planilhas (G3, worker `planilhas`), uma fotografia por cliente, com os envios por semana;
- os parceiros por frente no cadastro (C3), com WhatsApp, link do formulário e "não contatar" (A37);
- os modelos `formulario` e `cobranca` e o modal de mensagem com destino por frente e tarefa (X4, W2).

É o item W3 do inventário de paridade (`docs/specs/g8-paridade-gestao-inventario.md`).

## Decisão

1. **A semana da tarefa é `semanaDoEnvio(prazo)`.** É a mesma partição dos envios da planilha. A tarefa de sexta, 04/12, fala da semana de 30/11, e a resposta de sexta a segunda de manhã (o prazo do modelo de mensagem) cai nela. Uma regra só, em `packages/domain/formularios-dos-parceiros.ts`.
2. **"Respondeu" = existe envio daquela semana na aba da frente.** Planilha não cadastrada ou nunca lida = `sem_planilha` ("não dá para saber"), nunca "não respondeu".
3. **O worker marca sozinho.** Depois de cada leitura gravada, marca as caixas das tarefas de **envio** (`rotinas_internas.envio`) abertas cujo parceiro respondeu, e conclui a tarefa quando não sobra caixa. Roda como `sistema`, e a trilha do painel registra o ator. Fica em transação própria: se falhar, a leitura não se perde, e a próxima rodada tenta de novo.
4. **Só marca, nunca desmarca.** A caixa marcada à mão é de quem marcou.
5. **A tarefa de validação ("frentes") não é marcada.** Lá é gente conferindo se os dados vieram certos, e isso a planilha não sabe. Ela mostra a mesma situação, só para leitura.
6. **A lista de tarefas leva, por caixa com frente, o `formulario`:** situação, quando respondeu e quando a planilha foi lida (dia e hora já no fuso da carteira), nome do parceiro, `temWhatsapp`, `naoContatar` e a última mensagem confirmada daquela frente na tarefa.
7. **O botão é o modal de mensagem de sempre**, com destino `{cliente, tarefa, frente}`. O primeiro envio da tarefa usa o modelo `formulario`; depois de uma mensagem confirmada, usa `cobranca`. Respondido, marcado à mão, sem WhatsApp ou "não contatar": não há botão.

## Segurança e LGPD

- **Nenhum valor da planilha atravessa**, só instantes. O teste confere que o faturamento não aparece no corpo.
- **O telefone do parceiro não vai para a tela.** Sai só `temWhatsapp`, e o número é montado no servidor pelo modal (como em todo envio).
- **"Não contatar" (A37) continua barrando no servidor**, porque `montarMensagemDoCliente` recusa a mensagem.
- **A leitura usa o RLS de quem pede:** planilha e parceiros de outro grupo não aparecem.

## Alternativas recusadas

- **Marcar na leitura da lista (GET).** Seria escrita num GET, e cada visita reescreveria a trilha.
- **Só mostrar, sem marcar.** A tarefa nunca concluiria sozinha, e o pedido é justamente parar de conferir à mão.
- **Marcar também a validação.** A validação mede se os dados estão certos, não se chegaram.

## Consequências

- Cliente sem planilha cadastrada (2 dos 6 com formulário, em 07/12) mostra "sem planilha cadastrada" e só o botão. Cadastrar a planilha na ficha do cliente resolve.
- A marcação acontece no ritmo do worker (a cada rodada) ou no "Ler planilha agora" da ficha.
