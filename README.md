# Telaco

Aplicação web simples, leve e **sem necessidade de login** para compartilhar **tela (com áudio)** e **câmera** simultaneamente entre várias pessoas pela internet, usando um link HTTPS gratuito gerado na hora pelo **Cloudflare Tunnel**.

Ao abrir o link, a pessoa entra direto na sala:
- Se **ninguém estiver compartilhando**, aparece a tela inicial com os botões para compartilhar a **tela com áudio** ou alguma **câmera do PC**.
- Se **uma ou mais pessoas já estiverem compartilhando**, todas as telas e câmeras aparecem juntas em tempo real para todos os participantes.
- Qualquer participante pode compartilhar sua **tela e câmera ao mesmo tempo** enquanto assiste às transmissões dos outros.

---

## Instalação rápida com 1 comando (Windows)

Se você ainda não tem nada instalado (**Git**, **Node.js** e **Cloudflare Tunnel**), abra o **Prompt de Comando (CMD)**, cole todo o comando abaixo e aperte **Enter**:

```bat
winget install -e --id Git.Git --accept-source-agreements --accept-package-agreements & winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements & winget install -e --id Cloudflare.cloudflared --accept-source-agreements --accept-package-agreements & set "PATH=%PATH%;%ProgramFiles%\Git\cmd;%ProgramFiles%\nodejs;%ProgramFiles(x86)%\cloudflared;%ProgramFiles%\cloudflared" & git clone https://github.com/DigogSXD/telaco.git && cd telaco && call npm install && call npm start
```

O comando acima faz tudo automaticamente em sequência:
1. Instala **Git**, **Node.js (LTS)** e **Cloudflare Tunnel (`cloudflared`)** via `winget` (se algum já estiver instalado, ele apenas segue em frente).
2. Atualiza o `PATH` na mesma janela do CMD.
3. Baixa o projeto (`git clone`), instala as dependências (`npm install`) e já inicia o servidor com o link público da Cloudflare.

> **Nas próximas vezes**, você não precisa rodar tudo de novo: basta abrir a pasta `telaco` e dar **duplo clique em [`start.bat`](start.bat)** (ou rodar `npm start` dentro da pasta).

---

## Pré-requisitos (instalação manual / individual)

Caso prefira instalar manualmente cada ferramenta:

1. **Git**
   - Download: https://git-scm.com/downloads
   - Ou via `winget`:
     ```powershell
     winget install -e --id Git.Git
     ```

2. **Node.js** (versão 18 ou superior — recomendado LTS)
   - Download: https://nodejs.org/
   - Ou via `winget`:
     ```powershell
     winget install -e --id OpenJS.NodeJS.LTS
     ```

3. **Cloudflare Tunnel (`cloudflared`)**
   - Download: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/
   - Ou via `winget`:
     ```powershell
     winget install -e --id Cloudflare.cloudflared
     ```
   - **Não precisa ter conta na Cloudflare nem domínio próprio**: o projeto usa o modo gratuito **Quick Tunnel** (`cloudflared tunnel --url ...`), que gera automaticamente um endereço `https://xxxx.trycloudflare.com`.

4. **Navegador moderno** (Google Chrome, Microsoft Edge ou Firefox atualizado)
   - No Windows, **Chrome** ou **Edge** oferecem o melhor suporte para enviar áudio do sistema ou de uma guia do navegador junto com o compartilhamento de tela.

---

## Como rodar depois de instalado

### Iniciar servidor + Cloudflare Tunnel

No Windows, dê **duplo clique** em [`start.bat`](start.bat) ou execute na pasta do projeto:

```bash
npm start
```

O servidor irá:
1. Subir a aplicação localmente em `http://localhost:3000`.
2. Iniciar o `cloudflared` automaticamente e exibir no terminal o link público gratuito, por exemplo:
   ```text
   ==============================================================
     LINK DO CLOUDFLARE TUNNEL PRONTO PARA COMPARTILHAR:
     https://exemplo-aleatorio.trycloudflare.com
   ==============================================================
   ```
3. Se você abrir `http://localhost:3000`, também aparecerá um banner no topo com o botão **Copiar link público** para enviar facilmente para outras pessoas.

### Modo somente local (sem túnel)

Se quiser testar apenas na sua máquina sem abrir o túnel da Cloudflare:

```bash
npm run dev
```

*(Equivalente a `node server.js --no-tunnel`.)*

---

## Como usar

1. **Envie o link `https://...trycloudflare.com`** para quem vai entrar.
2. **Sem login**: quem abrir o link entra direto na sala (pode editar o próprio nome no topo se quiser).
3. **Compartilhar Tela com Áudio**:
   - Clique em **Compartilhar Tela com Áudio**.
   - Na janela do navegador, escolha a guia, janela ou tela inteira e **marque a opção de compartilhar o áudio** (ex.: *"Compartilhar áudio da guia"* ou *"Compartilhar áudio do sistema"*).
4. **Compartilhar Câmera**:
   - Selecione a câmera desejada (se houver mais de uma) e clique em **Compartilhar Câmera** (com opção de incluir microfone).
5. **Controles durante a visualização**:
   - Cada vídeo possui controle de **volume**, botão de **Mudo**, **Destacar** (coloca uma transmissão em tamanho maior acima das demais) e **Tela cheia**.
   - Se o navegador bloquear o áudio automático ao abrir a página pela primeira vez, basta clicar no botão **Ativar áudio de todos** no topo ou sobre o vídeo.
6. **Salas separadas (opcional)**:
   - Por padrão todos entram na sala `geral`, mas é possível criar salas diferentes adicionando `?sala=nome` no final do link (ex.: `https://...trycloudflare.com/?sala=amigos`).

---

## Como funciona por baixo dos panos

- **Backend ([`server.js`](server.js))**: servidor Node.js puro (`http`) + WebSockets (`ws`) responsável por servir os arquivos estáticos, gerenciar os participantes da sala, manter a conexão ativa através do túnel (heartbeat a cada 20s), repassar a sinalização WebRTC e gerenciar o processo do `cloudflared`.
- **Frontend ([`public/`](public/))**: HTML/CSS/JS puro sem frameworks pesados. Usa **WebRTC** (arquitetura P2P em malha com negociação automática *Perfect Negotiation* e servidores STUN públicos) para transmitir múltiplos fluxos de vídeo e áudio em tempo real diretamente entre os navegadores.
- **Por que HTTPS via Cloudflare Tunnel?** Os navegadores exigem um contexto seguro (**HTTPS**) para liberar acesso à captura de tela (`getDisplayMedia`) e câmera/microfone (`getUserMedia`) fora de `localhost`. O Quick Tunnel da Cloudflare já entrega HTTPS pronto gratuitamente.

---

## Observações

- O endereço gratuito `*.trycloudflare.com` é temporário e muda cada vez que o túnel é encerrado e iniciado novamente.
- Por usar WebRTC P2P direto entre os participantes, funciona muito bem para grupos pequenos/médios; redes corporativas com firewall muito restritivo que bloqueiem tráfego UDP P2P podem exigir um servidor TURN próprio.
- Para definir outra porta local, use a variável de ambiente `PORT` (ex.: `PORT=4000 npm start`).
