(() => {
  const ICE_CONFIG = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
    ],
  };

  const els = {
    connectionDot: document.getElementById('connectionDot'),
    connectionText: document.getElementById('connectionText'),
    roomBadge: document.getElementById('roomBadge'),
    peerCountText: document.getElementById('peerCountText'),
    dockParticipantsText: document.getElementById('dockParticipantsText'),
    nameInput: document.getElementById('nameInput'),
    copyLinkBtn: document.getElementById('copyLinkBtn'),
    copyLinkLabel: document.getElementById('copyLinkLabel'),
    tunnelBanner: document.getElementById('tunnelBanner'),
    tunnelUrlText: document.getElementById('tunnelUrlText'),
    copyTunnelBtn: document.getElementById('copyTunnelBtn'),
    audioUnlockBanner: document.getElementById('audioUnlockBanner'),
    unlockAudioBtn: document.getElementById('unlockAudioBtn'),
    emptyState: document.getElementById('emptyState'),
    emptySubtitle: document.getElementById('emptySubtitle'),
    emptyPeersList: document.getElementById('emptyPeersList'),
    emptyShareScreenBtn: document.getElementById('emptyShareScreenBtn'),
    emptyShareCameraBtn: document.getElementById('emptyShareCameraBtn'),
    screenAudioToggle: document.getElementById('screenAudioToggle'),
    cameraMicToggle: document.getElementById('cameraMicToggle'),
    cameraSelect: document.getElementById('cameraSelect'),
    refreshDevicesBtn: document.getElementById('refreshDevicesBtn'),
    streamsWorkspace: document.getElementById('streamsWorkspace'),
    spotlightContainer: document.getElementById('spotlightContainer'),
    streamsGrid: document.getElementById('streamsGrid'),
    toggleScreenBtn: document.getElementById('toggleScreenBtn'),
    toggleScreenLabel: document.getElementById('toggleScreenLabel'),
    toggleScreenAudioBtn: document.getElementById('toggleScreenAudioBtn'),
    toggleScreenAudioLabel: document.getElementById('toggleScreenAudioLabel'),
    toggleCameraBtn: document.getElementById('toggleCameraBtn'),
    toggleCameraLabel: document.getElementById('toggleCameraLabel'),
    toggleMicBtn: document.getElementById('toggleMicBtn'),
    toggleMicLabel: document.getElementById('toggleMicLabel'),
    muteAllBtn: document.getElementById('muteAllBtn'),
    muteAllLabel: document.getElementById('muteAllLabel'),
    toastContainer: document.getElementById('toastContainer'),
  };

  const urlParams = new URLSearchParams(window.location.search);
  const roomId = urlParams.get('sala') || 'geral';
  const savedName = localStorage.getItem('telaco_name') || '';

  let ws = null;
  let reconnectTimer = null;
  let myPeerId = null;
  let myName = savedName;
  let tunnelUrl = null;
  let globalMuted = false;
  let audioBlockedByBrowser = false;
  let spotlightKey = null; // e.g. "local:screen" or "<peerId>:<streamId>"

  /** @type {{ screen: MediaStream | null, camera: MediaStream | null }} */
  const localStreams = {
    screen: null,
    camera: null,
  };

  /** @type {Map<string, any>} */
  const peers = new Map();

  /** @type {Map<string, { muted: boolean, volume: number }>} */
  const cardAudioPrefs = new Map();

  /** @type {Map<string, { card: HTMLElement, video: HTMLVideoElement, stream: MediaStream }>} */
  const renderedCards = new Map();

  function showToast(message, type = 'info', durationMs = 3600) {
    const toast = document.createElement('div');
    const variantClass =
      type === 'error'
        ? 'toast-error'
        : type === 'success'
          ? 'toast-success'
          : type === 'warning'
            ? 'toast-warning'
            : '';
    toast.className = `toast ${variantClass}`.trim();
    toast.textContent = message;
    els.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, durationMs);
  }

  function setConnectionState(state, text) {
    els.connectionDot.className = `dot dot-${state}`;
    els.connectionText.textContent = text;
  }

  function getShareableUrl() {
    if (tunnelUrl && (location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      const target = new URL(tunnelUrl);
      if (roomId && roomId !== 'geral') {
        target.searchParams.set('sala', roomId);
      }
      return target.toString();
    }
    return window.location.href;
  }

  async function copyShareLink() {
    const link = getShareableUrl();
    try {
      await navigator.clipboard.writeText(link);
      showToast('Link copiado! Envie para quem vai entrar.', 'success');
      els.copyLinkLabel.textContent = 'Copiado!';
      setTimeout(() => {
        els.copyLinkLabel.textContent = 'Copiar link';
      }, 2000);
    } catch {
      window.prompt('Copie o link abaixo:', link);
    }
  }

  function sendWs(payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  function sendSignal(targetId, data) {
    sendWs({ type: 'signal', targetId, data });
  }

  function buildLocalStreamsMetadata() {
    const list = [];
    if (localStreams.screen) {
      list.push({
        streamId: localStreams.screen.id,
        kind: 'screen',
        hasAudio: localStreams.screen.getAudioTracks().length > 0,
        hasVideo: localStreams.screen.getVideoTracks().length > 0,
        label: 'Tela',
      });
    }
    if (localStreams.camera) {
      list.push({
        streamId: localStreams.camera.id,
        kind: 'camera',
        hasAudio: localStreams.camera.getAudioTracks().length > 0,
        hasVideo: localStreams.camera.getVideoTracks().length > 0,
        label: 'Câmera',
      });
    }
    return list;
  }

  function broadcastLocalStreamsMetadata() {
    sendWs({
      type: 'streams-update',
      streams: buildLocalStreamsMetadata(),
    });
  }

  function createPeerConnection(peer) {
    const pc = new RTCPeerConnection(ICE_CONFIG);
    peer.pc = pc;
    peer.makingOffer = false;
    peer.ignoreOffer = false;
    peer.isSettingRemoteAnswerPending = false;
    peer.polite = myPeerId < peer.peerId;

    // Add any active local tracks so newcomers receive everything immediately
    for (const kind of ['screen', 'camera']) {
      const stream = localStreams[kind];
      if (stream) {
        for (const track of stream.getTracks()) {
          pc.addTrack(track, stream);
        }
      }
    }

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) {
        sendSignal(peer.peerId, { candidate });
      }
    };

    pc.onnegotiationneeded = async () => {
      if (peer.makingOffer || pc.signalingState !== 'stable') return;
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        sendSignal(peer.peerId, { description: pc.localDescription });
      } catch (err) {
        console.error('Erro na negociação WebRTC:', err);
      } finally {
        peer.makingOffer = false;
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed' && !peer.polite) {
        pc.restartIce();
      }
    };

    pc.ontrack = (event) => {
      const stream = event.streams[0] || new MediaStream([event.track]);
      if (!peer.remoteStreams.has(stream.id)) {
        peer.remoteStreams.set(stream.id, stream);
        stream.addEventListener('addtrack', () => {
          renderStage();
        });
        stream.addEventListener('removetrack', () => {
          if (stream.getTracks().length === 0) {
            peer.remoteStreams.delete(stream.id);
          }
          renderStage();
        });
      }

      event.track.addEventListener('unmute', () => {
        renderStage();
      });

      event.track.addEventListener('ended', () => {
        if (stream.getTracks().every((t) => t.readyState === 'ended')) {
          peer.remoteStreams.delete(stream.id);
        }
        renderStage();
      });

      renderStage();
    };

    return pc;
  }

  async function handleSignal(fromId, data) {
    const peer = peers.get(fromId);
    if (!peer || !peer.pc) return;
    const pc = peer.pc;

    try {
      if (data.description) {
        const readyForOffer =
          !peer.makingOffer &&
          (pc.signalingState === 'stable' || peer.isSettingRemoteAnswerPending);
        const offerCollision = data.description.type === 'offer' && !readyForOffer;

        peer.ignoreOffer = !peer.polite && offerCollision;
        if (peer.ignoreOffer) {
          return;
        }

        peer.isSettingRemoteAnswerPending = data.description.type === 'answer';
        await pc.setRemoteDescription(data.description);
        peer.isSettingRemoteAnswerPending = false;

        while (peer.pendingCandidates && peer.pendingCandidates.length > 0) {
          const cand = peer.pendingCandidates.shift();
          try {
            await pc.addIceCandidate(cand);
          } catch (err) {
            if (!peer.ignoreOffer) {
              console.warn('Falha ao adicionar ICE candidate em fila:', err);
            }
          }
        }

        if (data.description.type === 'offer') {
          await pc.setLocalDescription();
          sendSignal(peer.peerId, { description: pc.localDescription });
        }
      } else if (data.candidate) {
        if (!pc.remoteDescription) {
          peer.pendingCandidates.push(data.candidate);
          return;
        }
        try {
          await pc.addIceCandidate(data.candidate);
        } catch (err) {
          if (!peer.ignoreOffer) {
            console.warn('Falha ao adicionar ICE candidate:', err);
          }
        }
      }
    } catch (err) {
      console.error('Erro processando sinal WebRTC:', err);
    }
  }

  function addPeer(peerInfo) {
    if (!peerInfo || peerInfo.peerId === myPeerId) return;
    if (peers.has(peerInfo.peerId)) return;

    const streamsMeta = new Map();
    for (const s of peerInfo.streams || []) {
      streamsMeta.set(s.streamId, s);
    }

    const peer = {
      peerId: peerInfo.peerId,
      name: peerInfo.name || 'Pessoa',
      streamsMeta,
      remoteStreams: new Map(),
      pendingCandidates: [],
      pc: null,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      polite: false,
    };

    peers.set(peer.peerId, peer);
    createPeerConnection(peer);
  }

  function removePeer(peerId) {
    const peer = peers.get(peerId);
    if (!peer) return;
    if (peer.pc) {
      peer.pc.close();
    }
    peers.delete(peerId);

    if (spotlightKey && spotlightKey.startsWith(`${peerId}:`)) {
      spotlightKey = null;
    }

    updateParticipantsUI();
    renderStage();
  }

  function resetAllPeers() {
    for (const peer of peers.values()) {
      if (peer.pc) {
        peer.pc.close();
      }
    }
    peers.clear();
  }

  function connectWebSocket() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    setConnectionState('connecting', 'Conectando...');
    const wsProtocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = new URL(`${wsProtocol}//${location.host}`);
    wsUrl.searchParams.set('sala', roomId);
    if (myName) {
      wsUrl.searchParams.set('nome', myName);
    }

    ws = new WebSocket(wsUrl.toString());

    ws.onopen = () => {
      setConnectionState('connected', 'Conectado');
    };

    ws.onmessage = async (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      switch (msg.type) {
        case 'welcome': {
          resetAllPeers();
          myPeerId = msg.peerId;
          myName = msg.name;
          els.nameInput.value = myName;
          els.roomBadge.textContent = `Sala: ${msg.roomId || roomId}`;

          if (msg.tunnelUrl) {
            updateTunnelBanner(msg.tunnelUrl);
          }

          for (const p of msg.peers || []) {
            addPeer(p);
          }

          if (localStreams.screen || localStreams.camera) {
            broadcastLocalStreamsMetadata();
          }

          updateParticipantsUI();
          renderStage();
          break;
        }

        case 'tunnel-url': {
          if (msg.tunnelUrl) {
            updateTunnelBanner(msg.tunnelUrl);
          }
          break;
        }

        case 'peer-joined': {
          addPeer(msg.peer);
          updateParticipantsUI();
          renderStage();
          break;
        }

        case 'peer-renamed': {
          if (msg.peerId === myPeerId) {
            myName = msg.name;
          } else {
            const peer = peers.get(msg.peerId);
            if (peer) {
              peer.name = msg.name;
            }
          }
          updateParticipantsUI();
          renderStage();
          break;
        }

        case 'peer-streams': {
          const peer = peers.get(msg.peerId);
          if (!peer) break;
          peer.streamsMeta.clear();
          for (const s of msg.streams || []) {
            peer.streamsMeta.set(s.streamId, s);
          }
          // Prune remoteStreams that are no longer listed by the sender
          for (const streamId of Array.from(peer.remoteStreams.keys())) {
            if (!peer.streamsMeta.has(streamId)) {
              peer.remoteStreams.delete(streamId);
            }
          }
          renderStage();
          break;
        }

        case 'peer-left': {
          removePeer(msg.peerId);
          break;
        }

        case 'signal': {
          await handleSignal(msg.fromId, msg.data);
          break;
        }
      }
    };

    ws.onclose = () => {
      setConnectionState('disconnected', 'Reconectando...');
      reconnectTimer = setTimeout(connectWebSocket, 2000);
    };

    ws.onerror = () => {
      // onclose handles reconnect
    };
  }

  function updateTunnelBanner(url) {
    tunnelUrl = url;
    const isLocalhost = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if (isLocalhost && tunnelUrl) {
      els.tunnelUrlText.textContent = tunnelUrl;
      els.tunnelBanner.classList.remove('hidden');
    } else {
      els.tunnelBanner.classList.add('hidden');
    }
  }

  function updateParticipantsUI() {
    const total = 1 + peers.size;
    els.peerCountText.textContent = `${total} ${total === 1 ? 'pessoa na sala' : 'pessoas na sala'}`;
    els.dockParticipantsText.textContent = `${total} online`;

    els.emptyPeersList.innerHTML = '';
    const selfPill = document.createElement('span');
    selfPill.className = 'peer-pill is-self';
    selfPill.textContent = `${myName || 'Você'} (você)`;
    els.emptyPeersList.appendChild(selfPill);

    for (const peer of peers.values()) {
      const pill = document.createElement('span');
      pill.className = 'peer-pill';
      pill.textContent = peer.name;
      els.emptyPeersList.appendChild(pill);
    }
  }

  function attachLocalStreamToPeers(stream) {
    for (const peer of peers.values()) {
      if (!peer.pc) continue;
      for (const track of stream.getTracks()) {
        peer.pc.addTrack(track, stream);
      }
    }
  }

  function detachLocalStreamFromPeers(stream) {
    const trackSet = new Set(stream.getTracks());
    for (const peer of peers.values()) {
      if (!peer.pc) continue;
      for (const sender of peer.pc.getSenders()) {
        if (sender.track && trackSet.has(sender.track)) {
          peer.pc.removeTrack(sender);
        }
      }
    }
  }

  async function requestDisplayStream(wantAudio) {
    const audioConstraints = wantAudio
      ? {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        }
      : false;

    try {
      return await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: 60, max: 60 },
        },
        audio: audioConstraints,
        systemAudio: wantAudio ? 'include' : 'exclude',
        surfaceSwitching: 'include',
      });
    } catch (err) {
      if (err && (err.name === 'OverconstrainedError' || err.name === 'TypeError')) {
        return await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: wantAudio,
        });
      }
      throw err;
    }
  }

  function configureScreenStream(stream) {
    const [videoTrack] = stream.getVideoTracks();
    if (videoTrack) {
      videoTrack.addEventListener('ended', () => {
        if (localStreams.screen === stream) {
          stopLocalStream('screen');
        }
      });
    }

    for (const audioTrack of stream.getAudioTracks()) {
      if ('contentHint' in audioTrack) {
        audioTrack.contentHint = 'music';
      }
      audioTrack.addEventListener('ended', () => {
        if (localStreams.screen === stream) {
          broadcastLocalStreamsMetadata();
          updateControlsUI();
          renderStage();
        }
      });
    }
  }

  async function startScreenShare() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      showToast('Compartilhamento de tela requer HTTPS (link do Cloudflare) ou localhost.', 'error');
      return;
    }

    if (localStreams.screen) {
      stopLocalStream('screen');
      return;
    }

    const wantAudio = els.screenAudioToggle ? els.screenAudioToggle.checked : true;

    try {
      const stream = await requestDisplayStream(wantAudio);
      localStreams.screen = stream;
      configureScreenStream(stream);

      broadcastLocalStreamsMetadata();
      attachLocalStreamToPeers(stream);
      updateControlsUI();
      renderStage();

      if (wantAudio && stream.getAudioTracks().length === 0) {
        showToast(
          'Tela compartilhada sem áudio. No seletor do navegador, escolha "Tela inteira" e marque "Compartilhar áudio do sistema" (ou escolha uma Guia com áudio).',
          'warning',
          7500
        );
      } else if (stream.getAudioTracks().length > 0) {
        showToast('Tela compartilhada com áudio!', 'success');
      } else {
        showToast('Tela compartilhada com sucesso!', 'success');
      }
    } catch (err) {
      if (err && err.name !== 'AbortError' && err.name !== 'NotAllowedError') {
        showToast(`Não foi possível compartilhar a tela: ${err.message}`, 'error');
      }
    }
  }

  async function restartScreenShareWithAudio() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      showToast('Compartilhamento de tela requer HTTPS (link do Cloudflare) ou localhost.', 'error');
      return;
    }

    try {
      const nextStream = await requestDisplayStream(true);
      const prevStream = localStreams.screen;

      if (prevStream) {
        detachLocalStreamFromPeers(prevStream);
        for (const track of prevStream.getTracks()) {
          track.stop();
        }
      }

      localStreams.screen = nextStream;
      configureScreenStream(nextStream);

      broadcastLocalStreamsMetadata();
      attachLocalStreamToPeers(nextStream);
      updateControlsUI();
      renderStage();

      if (nextStream.getAudioTracks().length === 0) {
        showToast(
          'Ainda sem faixa de áudio. Escolha "Tela inteira" e ative "Compartilhar áudio do sistema" (ou selecione uma Guia do navegador).',
          'warning',
          7500
        );
      } else {
        showToast('Áudio da tela ativado na transmissão!', 'success');
      }
    } catch (err) {
      if (err && err.name !== 'AbortError' && err.name !== 'NotAllowedError') {
        showToast(`Não foi possível atualizar a transmissão: ${err.message}`, 'error');
      }
    }
  }

  async function startCameraShare() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast('Câmera requer HTTPS (link do Cloudflare) ou localhost.', 'error');
      return;
    }

    if (localStreams.camera) {
      stopLocalStream('camera');
      return;
    }

    const selectedDeviceId = els.cameraSelect ? els.cameraSelect.value : '';
    const wantMic = els.cameraMicToggle ? els.cameraMicToggle.checked : true;

    try {
      const videoConstraints = selectedDeviceId
        ? { deviceId: { exact: selectedDeviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { width: { ideal: 1280 }, height: { ideal: 720 } };

      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: wantMic
          ? {
              echoCancellation: true,
              noiseSuppression: true,
            }
          : false,
      });

      localStreams.camera = stream;
      const [videoTrack] = stream.getVideoTracks();
      if (videoTrack) {
        videoTrack.addEventListener('ended', () => {
          stopLocalStream('camera');
        });
      }

      await refreshCameraList();
      broadcastLocalStreamsMetadata();
      attachLocalStreamToPeers(stream);
      updateControlsUI();
      renderStage();
      showToast('Câmera compartilhada!', 'success');
    } catch (err) {
      if (err && err.name !== 'AbortError' && err.name !== 'NotAllowedError') {
        showToast(`Erro ao acessar câmera: ${err.message}`, 'error');
      } else {
        showToast('Permissão de câmera negada ou cancelada.', 'error');
      }
    }
  }

  function stopLocalStream(kind) {
    const stream = localStreams[kind];
    if (!stream) return;

    detachLocalStreamFromPeers(stream);
    for (const track of stream.getTracks()) {
      track.stop();
    }
    localStreams[kind] = null;

    if (spotlightKey === `local:${kind}`) {
      spotlightKey = null;
    }

    broadcastLocalStreamsMetadata();
    updateControlsUI();
    renderStage();
  }

  function toggleLocalScreenAudio() {
    if (!localStreams.screen) return;
    const audioTracks = localStreams.screen.getAudioTracks();
    if (audioTracks.length === 0) return;

    const nextEnabled = !audioTracks[0].enabled;
    for (const track of audioTracks) {
      track.enabled = nextEnabled;
    }
    updateControlsUI();
  }

  function toggleLocalMic() {
    if (!localStreams.camera) return;
    const audioTracks = localStreams.camera.getAudioTracks();
    if (audioTracks.length === 0) return;

    const nextEnabled = !audioTracks[0].enabled;
    for (const track of audioTracks) {
      track.enabled = nextEnabled;
    }
    updateControlsUI();
  }

  function updateControlsUI() {
    const sharingScreen = Boolean(localStreams.screen);
    els.toggleScreenBtn.className = `btn ${sharingScreen ? 'btn-danger' : 'btn-primary'}`;
    els.toggleScreenLabel.textContent = sharingScreen ? 'Parar Tela' : 'Compartilhar Tela com Áudio';

    const screenAudioTracks = localStreams.screen ? localStreams.screen.getAudioTracks() : [];
    if (sharingScreen && screenAudioTracks.length > 0) {
      els.toggleScreenAudioBtn.classList.remove('hidden');
      const screenAudioActive = screenAudioTracks[0].enabled;
      els.toggleScreenAudioLabel.textContent = screenAudioActive ? 'Som da Tela: Ativo' : 'Som da Tela: Mudo';
      els.toggleScreenAudioBtn.className = `btn ${screenAudioActive ? 'btn-secondary' : 'btn-danger'}`;
    } else {
      els.toggleScreenAudioBtn.classList.add('hidden');
    }

    const sharingCamera = Boolean(localStreams.camera);
    els.toggleCameraBtn.className = `btn ${sharingCamera ? 'btn-danger' : 'btn-accent'}`;
    els.toggleCameraLabel.textContent = sharingCamera ? 'Parar Câmera' : 'Compartilhar Câmera';

    const cameraAudioTracks = localStreams.camera ? localStreams.camera.getAudioTracks() : [];
    if (sharingCamera && cameraAudioTracks.length > 0) {
      els.toggleMicBtn.classList.remove('hidden');
      const micActive = cameraAudioTracks[0].enabled;
      els.toggleMicLabel.textContent = micActive ? 'Mic: Ativo' : 'Mic: Mudo';
      els.toggleMicBtn.className = `btn ${micActive ? 'btn-secondary' : 'btn-danger'}`;
    } else {
      els.toggleMicBtn.classList.add('hidden');
    }

    els.muteAllLabel.textContent = globalMuted ? 'Áudio: Mudo' : 'Áudio: Ligado';
    els.muteAllBtn.className = `btn ${globalMuted ? 'btn-danger' : 'btn-ghost'}`;
  }

  async function refreshCameraList() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cameras = devices.filter((d) => d.kind === 'videoinput');
      const currentVal = els.cameraSelect.value;

      els.cameraSelect.innerHTML = '<option value="">Câmera padrão</option>';
      cameras.forEach((cam, idx) => {
        const opt = document.createElement('option');
        opt.value = cam.deviceId;
        opt.textContent = cam.label || `Câmera ${idx + 1}`;
        els.cameraSelect.appendChild(opt);
      });

      if (currentVal && cameras.some((c) => c.deviceId === currentVal)) {
        els.cameraSelect.value = currentVal;
      }
    } catch {
      // Ignore enumerate failure before permission
    }
  }

  function collectActiveStreams() {
    const items = [];

    if (localStreams.screen) {
      items.push({
        key: 'local:screen',
        isLocal: true,
        localKind: 'screen',
        kind: 'screen',
        ownerName: `${myName || 'Você'} (Você)`,
        hasAudio: localStreams.screen.getAudioTracks().length > 0,
        stream: localStreams.screen,
      });
    }

    if (localStreams.camera) {
      items.push({
        key: 'local:camera',
        isLocal: true,
        localKind: 'camera',
        kind: 'camera',
        ownerName: `${myName || 'Você'} (Você)`,
        hasAudio: localStreams.camera.getAudioTracks().length > 0,
        stream: localStreams.camera,
      });
    }

    for (const peer of peers.values()) {
      for (const [streamId, stream] of peer.remoteStreams.entries()) {
        if (stream.getTracks().length === 0) continue;
        const meta = peer.streamsMeta.get(streamId);
        // Only render streams still announced if metadata exists, or fallback if track arrived slightly before metadata
        if (peer.streamsMeta.size > 0 && !meta) continue;

        items.push({
          key: `${peer.peerId}:${streamId}`,
          isLocal: false,
          kind: meta ? meta.kind : 'screen',
          ownerName: peer.name,
          hasAudio: (meta && meta.hasAudio) || stream.getAudioTracks().length > 0,
          stream,
        });
      }
    }

    return items;
  }

  function applyCardAudioState(item, video, overlayEl, muteBtn, volSlider) {
    if (item.isLocal) {
      // Never play own audio locally to avoid echo
      video.muted = true;
      return;
    }

    const pref = cardAudioPrefs.get(item.key) || { muted: false, volume: 1 };
    cardAudioPrefs.set(item.key, pref);

    video.volume = pref.volume;
    const shouldMute = globalMuted || pref.muted || audioBlockedByBrowser;
    video.muted = shouldMute;

    if (muteBtn) {
      muteBtn.classList.toggle('hidden', !item.hasAudio);
      muteBtn.textContent = globalMuted || pref.muted ? 'Mudo' : 'Som';
      muteBtn.classList.toggle('active', !(globalMuted || pref.muted));
    }
    if (volSlider) {
      volSlider.classList.toggle('hidden', !item.hasAudio);
      volSlider.value = String(pref.volume);
    }
    if (overlayEl) {
      overlayEl.classList.toggle('hidden', !audioBlockedByBrowser || !item.hasAudio);
    }
  }

  async function safePlayVideo(video, item, overlayEl, muteBtn, volSlider) {
    try {
      await video.play();
    } catch (err) {
      if (err && err.name === 'NotAllowedError' && !video.muted) {
        audioBlockedByBrowser = true;
        els.audioUnlockBanner.classList.remove('hidden');
        video.muted = true;
        applyCardAudioState(item, video, overlayEl, muteBtn, volSlider);
        try {
          await video.play();
        } catch {
          // Wait for user interaction
        }
      }
    }
  }

  function unlockAllBlockedAudio() {
    audioBlockedByBrowser = false;
    els.audioUnlockBanner.classList.add('hidden');
    for (const [key, entry] of renderedCards.entries()) {
      if (!entry.card.classList.contains('is-local')) {
        const pref = cardAudioPrefs.get(key);
        entry.video.muted = globalMuted || Boolean(pref && pref.muted);
        entry.video.play().catch(() => {});
      }
    }
    renderStage();
  }

  function createOrUpdateStreamCard(item) {
    let existing = renderedCards.get(item.key);
    let card;
    let video;

    if (!existing) {
      card = document.createElement('article');
      card.className = `stream-card ${item.isLocal ? 'is-local' : ''}`;
      card.dataset.key = item.key;

      const videoWrap = document.createElement('div');
      videoWrap.className = `stream-video-wrap ${item.kind === 'camera' ? 'is-camera' : ''}`;

      video = document.createElement('video');
      video.autoplay = true;
      video.playsInline = true;
      video.muted = item.isLocal;
      video.srcObject = item.stream;

      const audioOverlay = document.createElement('div');
      audioOverlay.className = 'stream-audio-blocked-overlay hidden';
      audioOverlay.addEventListener('click', unlockAllBlockedAudio);
      const unlockBtn = document.createElement('button');
      unlockBtn.type = 'button';
      unlockBtn.className = 'btn btn-primary';
      unlockBtn.textContent = 'Clique para ativar o áudio';
      audioOverlay.appendChild(unlockBtn);

      videoWrap.appendChild(video);
      videoWrap.appendChild(audioOverlay);

      const footer = document.createElement('div');
      footer.className = 'stream-card-footer';

      const identity = document.createElement('div');
      identity.className = 'stream-identity';

      const ownerEl = document.createElement('span');
      ownerEl.className = 'stream-owner';

      const kindBadge = document.createElement('span');
      kindBadge.className = `kind-badge ${item.kind === 'camera' ? 'kind-camera' : 'kind-screen'}`;

      const audioBadge = document.createElement('span');
      audioBadge.className = 'audio-badge';
      audioBadge.textContent = 'Áudio';

      identity.appendChild(ownerEl);
      identity.appendChild(kindBadge);
      identity.appendChild(audioBadge);

      const controls = document.createElement('div');
      controls.className = 'stream-controls';

      let muteBtn = null;
      let volSlider = null;
      let includeAudioBtn = null;

      if (!item.isLocal) {
        muteBtn = document.createElement('button');
        muteBtn.type = 'button';
        muteBtn.className = 'icon-btn hidden';
        muteBtn.addEventListener('click', () => {
          const pref = cardAudioPrefs.get(item.key) || { muted: false, volume: 1 };
          pref.muted = !pref.muted;
          cardAudioPrefs.set(item.key, pref);
          if (audioBlockedByBrowser) {
            audioBlockedByBrowser = false;
            els.audioUnlockBanner.classList.add('hidden');
          }
          applyCardAudioState(item, video, audioOverlay, muteBtn, volSlider);
          video.play().catch(() => {});
        });

        volSlider = document.createElement('input');
        volSlider.type = 'range';
        volSlider.min = '0';
        volSlider.max = '1';
        volSlider.step = '0.05';
        volSlider.value = '1';
        volSlider.className = 'volume-slider hidden';
        volSlider.title = 'Volume';
        volSlider.addEventListener('input', () => {
          const pref = cardAudioPrefs.get(item.key) || { muted: false, volume: 1 };
          pref.volume = Number(volSlider.value);
          pref.muted = pref.volume === 0;
          cardAudioPrefs.set(item.key, pref);
          applyCardAudioState(item, video, audioOverlay, muteBtn, volSlider);
        });

        controls.appendChild(muteBtn);
        controls.appendChild(volSlider);
      } else if (item.localKind === 'screen') {
        includeAudioBtn = document.createElement('button');
        includeAudioBtn.type = 'button';
        includeAudioBtn.className = 'icon-btn hidden';
        includeAudioBtn.textContent = 'Incluir áudio';
        includeAudioBtn.title = 'Selecionar tela ou guia novamente com áudio do sistema';
        includeAudioBtn.addEventListener('click', restartScreenShareWithAudio);
        controls.appendChild(includeAudioBtn);
      }

      const spotlightBtn = document.createElement('button');
      spotlightBtn.type = 'button';
      spotlightBtn.className = 'icon-btn';
      spotlightBtn.textContent = 'Destacar';
      spotlightBtn.addEventListener('click', () => {
        spotlightKey = spotlightKey === item.key ? null : item.key;
        renderStage();
      });
      controls.appendChild(spotlightBtn);

      const fullBtn = document.createElement('button');
      fullBtn.type = 'button';
      fullBtn.className = 'icon-btn';
      fullBtn.textContent = 'Tela cheia';
      fullBtn.addEventListener('click', () => {
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        } else {
          videoWrap.requestFullscreen().catch(() => {});
        }
      });
      controls.appendChild(fullBtn);

      if (item.isLocal) {
        const stopBtn = document.createElement('button');
        stopBtn.type = 'button';
        stopBtn.className = 'icon-btn danger';
        stopBtn.textContent = 'Parar';
        stopBtn.addEventListener('click', () => {
          stopLocalStream(item.localKind);
        });
        controls.appendChild(stopBtn);
      }

      footer.appendChild(identity);
      footer.appendChild(controls);

      card.appendChild(videoWrap);
      card.appendChild(footer);

      existing = {
        card,
        video,
        videoWrap,
        ownerEl,
        kindBadge,
        audioBadge,
        audioOverlay,
        muteBtn,
        volSlider,
        includeAudioBtn,
        spotlightBtn,
      };
      renderedCards.set(item.key, existing);
    }

    existing.ownerEl.textContent = item.ownerName;
    existing.kindBadge.textContent = item.kind === 'camera' ? 'Câmera' : 'Tela';
    existing.kindBadge.className = `kind-badge ${item.kind === 'camera' ? 'kind-camera' : 'kind-screen'}`;
    existing.videoWrap.className = `stream-video-wrap ${item.kind === 'camera' ? 'is-camera' : ''}`;
    if (item.hasAudio) {
      existing.audioBadge.textContent = 'Áudio';
      existing.audioBadge.className = 'audio-badge';
    } else if (item.isLocal && item.localKind === 'screen') {
      existing.audioBadge.textContent = 'Sem áudio';
      existing.audioBadge.className = 'audio-badge is-missing';
    } else {
      existing.audioBadge.className = 'audio-badge hidden';
    }
    if (existing.includeAudioBtn) {
      existing.includeAudioBtn.classList.toggle('hidden', item.hasAudio);
    }
    existing.spotlightBtn.classList.toggle('active', spotlightKey === item.key);
    existing.spotlightBtn.textContent = spotlightKey === item.key ? 'Grade' : 'Destacar';

    if (existing.video.srcObject !== item.stream) {
      existing.video.srcObject = item.stream;
    }

    applyCardAudioState(item, existing.video, existing.audioOverlay, existing.muteBtn, existing.volSlider);
    safePlayVideo(existing.video, item, existing.audioOverlay, existing.muteBtn, existing.volSlider);

    return existing.card;
  }

  function renderStage() {
    const activeItems = collectActiveStreams();
    const activeKeys = new Set(activeItems.map((i) => i.key));

    for (const [key, entry] of renderedCards.entries()) {
      if (!activeKeys.has(key)) {
        entry.video.srcObject = null;
        entry.card.remove();
        renderedCards.delete(key);
      }
    }

    if (activeItems.length === 0) {
      spotlightKey = null;
      els.emptyState.classList.remove('hidden');
      els.streamsWorkspace.classList.add('hidden');
      return;
    }

    els.emptyState.classList.add('hidden');
    els.streamsWorkspace.classList.remove('hidden');

    if (spotlightKey && !activeKeys.has(spotlightKey)) {
      spotlightKey = null;
    }

    const spotlightCards = [];
    const gridCards = [];
    for (const item of activeItems) {
      const card = createOrUpdateStreamCard(item);
      if (spotlightKey === item.key) {
        spotlightCards.push(card);
      } else {
        gridCards.push(card);
      }
    }

    reconcileContainer(els.spotlightContainer, spotlightCards);
    reconcileContainer(els.streamsGrid, gridCards);

    els.spotlightContainer.classList.toggle('hidden', spotlightCards.length === 0);
    els.streamsGrid.classList.toggle('single-stream', gridCards.length === 1 && !spotlightKey);
  }

  function reconcileContainer(container, desiredCards) {
    const desiredSet = new Set(desiredCards);
    for (const child of Array.from(container.children)) {
      if (!desiredSet.has(child)) {
        container.removeChild(child);
      }
    }
    desiredCards.forEach((card, index) => {
      const currentAtIndex = container.children[index];
      if (currentAtIndex !== card) {
        container.insertBefore(card, currentAtIndex || null);
      }
    });
  }

  // Event listeners
  els.emptyShareScreenBtn.addEventListener('click', startScreenShare);
  els.toggleScreenBtn.addEventListener('click', startScreenShare);
  els.toggleScreenAudioBtn.addEventListener('click', toggleLocalScreenAudio);

  els.emptyShareCameraBtn.addEventListener('click', startCameraShare);
  els.toggleCameraBtn.addEventListener('click', startCameraShare);

  els.toggleMicBtn.addEventListener('click', toggleLocalMic);

  els.muteAllBtn.addEventListener('click', () => {
    globalMuted = !globalMuted;
    if (!globalMuted && audioBlockedByBrowser) {
      audioBlockedByBrowser = false;
      els.audioUnlockBanner.classList.add('hidden');
    }
    updateControlsUI();
    renderStage();
  });

  els.unlockAudioBtn.addEventListener('click', unlockAllBlockedAudio);
  els.copyLinkBtn.addEventListener('click', copyShareLink);
  els.copyTunnelBtn.addEventListener('click', copyShareLink);
  els.refreshDevicesBtn.addEventListener('click', refreshCameraList);

  let renameTimer = null;
  els.nameInput.addEventListener('input', () => {
    const val = els.nameInput.value.trim();
    localStorage.setItem('telaco_name', val);
    clearTimeout(renameTimer);
    renameTimer = setTimeout(() => {
      if (val) {
        myName = val;
        sendWs({ type: 'rename', name: val });
        updateParticipantsUI();
        renderStage();
      }
    }, 350);
  });

  // Clean up tracks on tab close
  window.addEventListener('beforeunload', () => {
    for (const kind of ['screen', 'camera']) {
      if (localStreams[kind]) {
        for (const t of localStreams[kind].getTracks()) {
          t.stop();
        }
      }
    }
    if (ws) ws.close();
  });

  updateControlsUI();
  refreshCameraList();
  connectWebSocket();
})();
