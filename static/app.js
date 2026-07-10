let ws;
let localStream;
let peerConnection;
let myId = "";
let targetId = "";

let isMicMuted = false;
let isSpeakerMuted = false;
let isLineBusy = false; 

const rtcConfig = { 
    iceServers: [
        { 
            urls: "stun:stun.l.google.com:19302" 
        },
        { 
            urls: "stun:stun1.l.google.com:19302" 
        },
        { 
            urls: "stun:stun2.l.google.com:19302" 
        },
        { 
            urls: "stun:stun3.l.google.com:19302" 
        },
        { 
            urls: "stun:stun4.l.google.com:19302" 
        }
    ] 
};



function showScreen(screenId) {
    document.getElementById('screenLogin').classList.add('hidden');
    document.getElementById('screenMain').classList.add('hidden');
    document.getElementById('screenIncoming').classList.add('hidden');
    document.getElementById('screenCall').classList.add('hidden');
    document.getElementById(screenId).classList.remove('hidden');
}

async function initMedia() {
    // Если микрофон уже был захвачен ранее, не запрашиваем его повторно
    if (localStream) return true; 
    
    try {
        console.log("Запрос доступа к микрофону...");
        localStream = await navigator.mediaDevices.getUserMedia({ 
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }, 
            video: false 
        });
        console.log("Микрофон успешно захвачен");
        return true;
    } catch (e) {
        alert("Без доступа к микрофону совершить звонок невозможно: " + e.message);
        return false;
    }
}

// Настройка WebRTC соединения
function createPeerConnection() {
    console.log("Создание RTCPeerConnection...");
    peerConnection = new RTCPeerConnection(rtcConfig);
    
    // ВАЖНО: Сначала добавляем треки своего микрофона, чтобы WebRTC знал, что это двусторонний звонок
    if (localStream) {
        localStream.getTracks().forEach(track => peerConnection.addTrack(track, localStream));
        console.log("Локальный микрофон добавлен в WebRTC сессию");
    }

    peerConnection.ontrack = (event) => {
        console.log("Получен аудиопоток от собеседника!");
        const remoteAudio = document.getElementById('remoteAudio');
        if (remoteAudio.srcObject === event.streams[0]) return;
        remoteAudio.srcObject = event.streams[0];
    };

    peerConnection.onicecandidate = (event) => {
        if (event.candidate) {
            ws.send(JSON.stringify({ type: 'candidate', candidate: event.candidate, target_id: targetId }));
        }
    };
}

document.getElementById('loginBtn').onclick = () => {
    myId = document.getElementById('usernameInput').value.trim();
    if (!myId) return alert("Введите имя");

    const protocol = window.location.protocol === 'https:' ? 'wss://' : 'ws://';
    ws = new WebSocket(`${protocol}${window.location.host}/ws/${myId}`);

    ws.onopen = () => {
        document.getElementById('myUsername').innerText = myId;
        showScreen('screenMain');
    };

    ws.onmessage = async (message) => {
        const data = JSON.parse(message.data);

        if (data.type === 'user_list') {
            // ... (код обновления списка пользователей остается прежним) ...
            const listDiv = document.getElementById('userList');
            listDiv.innerHTML = "";
            data.users.forEach(user => {
                if (user !== myId) {
                    const item = document.createElement('div');
                    item.className = "user-item";
                    item.innerText = user;
                    item.onclick = () => {
                        document.querySelectorAll('.user-item').forEach(el => el.classList.remove('selected'));
                        item.classList.add('selected');
                        targetId = user;
                    };
                    listDiv.appendChild(item);
                }
            });
            if (listDiv.innerHTML === "") {
                listDiv.innerHTML = "<div style='padding:10px; color:#aaa; font-size:13px;'>Нет никого в сети</div>";
            }
        }
        
        // ОБРАБОТКА ВХОДЯЩЕГО ЗВОНКА (С ПРОВЕРКОЙ НА ЗАНЯТОСТЬ)
        else if (data.type === 'offer') {
            // КРИТИЧЕСКОЕ ИСПРАВЛЕНИЕ: Если мы уже с кем-то говорим или нам уже звонят
            if (isLineBusy) {
                console.log(`Линия занята. Отклоняем звонок от ${data.sender_id}`);
                ws.send(JSON.stringify({ type: 'busy', target_id: data.sender_id }));
                return;
            }

            // Если свободны — помечаем линию занятой и готовим звонок
            isLineBusy = true;
            targetId = data.sender_id;
            
            if (!peerConnection) createPeerConnection();
            await peerConnection.setRemoteDescription(new RTCSessionDescription(data.offer));

            document.getElementById('incomingUsername').innerText = targetId;
            showScreen('screenIncoming');
        } 
        
        else if (data.type === 'answer') {
            document.getElementById('status').innerText = "Разговор...";
            await peerConnection.setRemoteDescription(new RTCSessionDescription(data.answer));
        } 
        
        else if (data.type === 'candidate') {
            if (peerConnection && peerConnection.remoteDescription) {
                try { await peerConnection.addIceCandidate(new RTCIceCandidate(data.candidate)); } catch (e) {}
            }
        }
        
        // ОБРАБОТКА СИТУАЦИИ «АБОНЕНТ ЗАНЯТ»
        else if (data.type === 'busy') {
            alert(`Пользователь ${data.sender_id} сейчас занят другим разговором.`);
            resetCallState();
        }

        else if (data.type === 'hangup') {
            resetCallState();
        }
    };
};

// Нажатие кнопки «Позвонить» (Вызывающий)
document.getElementById('callBtn').onclick = async () => {
    if (!targetId) return alert("Сначала выберите пользователя из списка!");
    
    // СНАЧАЛА ЗАПРАШИВАЕМ МИКРОФОН. Если юзер отказал — выходим
    const hasMic = await initMedia();
    if (!hasMic) return; 

    isLineBusy = true;
    
    document.getElementById('remoteUsername').innerText = targetId;
    showScreen('screenCall');
    document.getElementById('status').innerText = "Вызов...";

    createPeerConnection();
    const offer = await peerConnection.createOffer({ offerToReceiveAudio: true });
    await peerConnection.setLocalDescription(offer);
    ws.send(JSON.stringify({ type: 'offer', offer: offer, target_id: targetId }));
};

// Нажатие кнопки «Принять» (Вызываемый)
document.getElementById('acceptBtn').onclick = async () => {
    // ЗАПРАШИВАЕМ МИКРОФОН ПРИ ПРИЕМЕ. Если отказ — сбрасываем звонок
    const hasMic = await initMedia();
    if (!hasMic) {
        if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'hangup', target_id: targetId }));
        }
        resetCallState();
        return;
    }

    document.getElementById('remoteUsername').innerText = targetId;
    showScreen('screenCall');
    document.getElementById('status').innerText = "Разговор...";

    // Обновляем peerConnection, чтобы он подтянул только что захваченный микрофон
    if (localStream) {
        localStream.getTracks().forEach(track => peerConnection.addTrack(track, localStream));
    }

    const answer = await peerConnection.createAnswer();
    await peerConnection.setLocalDescription(answer);
    
    ws.send(JSON.stringify({ type: 'answer', answer: answer, target_id: targetId }));
};


document.getElementById('rejectBtn').onclick = () => {
    if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'hangup', target_id: targetId }));
    }
    resetCallState();
};

document.getElementById('muteMicBtn').onclick = () => {
    if (!localStream) return;
    isMicMuted = !isMicMuted;
    localStream.getAudioTracks().forEach(track => track.enabled = !isMicMuted);
    
    const btn = document.getElementById('muteMicBtn');
    if (isMicMuted) {
        btn.innerText = "Включить микрофон";
        btn.classList.add('active');
    } else {
        btn.innerText = "Выкл. микрофон";
        btn.classList.remove('active');
    }
};

document.getElementById('muteSpeakerBtn').onclick = () => {
    const remoteAudio = document.getElementById('remoteAudio');
    isSpeakerMuted = !isSpeakerMuted;
    remoteAudio.muted = isSpeakerMuted;

    const btn = document.getElementById('muteSpeakerBtn');
    if (isSpeakerMuted) {
        btn.innerText = "Включить звук";
        btn.classList.add('active');
    } else {
        btn.innerText = "Выкл. звук собеседника";
        btn.classList.remove('active');
    }
};

document.getElementById('hangupBtn').onclick = () => {
    if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'hangup', target_id: targetId }));
    }
    resetCallState();
};

function resetCallState() {
    if (peerConnection) {
        peerConnection.close();
        peerConnection = null;
    }
    
    isLineBusy = false;
    isMicMuted = false;
    isSpeakerMuted = false;

    // КРИТИЧЕСКОЕ ИСПРАВЛЕНИЕ: Полностью выключаем микрофон и удаляем поток,
    // чтобы иконка записи в браузере/телефоне погасла
    if (localStream) {
        localStream.getTracks().forEach(track => track.stop()); // Физически тушит микрофон
        localStream = null; // Очищаем переменную для следующего вызова
    }

    document.getElementById('remoteAudio').muted = false;
    document.getElementById('remoteAudio').srcObject = null;

    document.getElementById('muteMicBtn').innerText = "Выкл. микрофон";
    document.getElementById('muteMicBtn').className = "secondary";
    document.getElementById('muteSpeakerBtn').innerText = "Выкл. звук собеседника";
    document.getElementById('muteSpeakerBtn').className = "secondary";

    targetId = "";
    showScreen('screenMain');
}

// initMedia();
window.onbeforeunload = () => {
    if (ws && ws.readyState === WebSocket.OPEN && targetId) {
        ws.send(JSON.stringify({ type: 'hangup', target_id: targetId }));
    }
};
