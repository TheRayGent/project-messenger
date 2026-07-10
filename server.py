import json
import os

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles

app = FastAPI()

app.mount('/static', StaticFiles(directory='static'), name='static')

# Хранилище: { user_id: websocket }
active_connections: dict[str, WebSocket] = {}

# НОВОЕ: Хранилище активных звонков { user_id: target_id }
# Хранит двусторонние связи, чтобы знать, кто с кем общается в данный момент
active_calls: dict[str, str] = {}


@app.get('/')
async def get_index():
    if os.path.exists('index.html'):
        with open('index.html', 'r', encoding='utf-8') as f:
            return HTMLResponse(content=f.read(), status_code=200)
    return HTMLResponse(
        content='<h3>Файл index.html не найден!</h3>', status_code=404
    )


async def broadcast_user_list():
    users = list(active_connections.keys())
    payload = json.dumps({'type': 'user_list', 'users': users})
    for connection in active_connections.values():
        try:
            await connection.send_text(payload)
        except Exception:
            pass


@app.websocket('/ws/{user_id}')
async def websocket_endpoint(websocket: WebSocket, user_id: str):
    await websocket.accept()
    active_connections[user_id] = websocket
    print(f'Пользователь {user_id} подключился')

    await broadcast_user_list()

    try:
        while True:
            raw_data = await websocket.receive_text()
            data = json.loads(raw_data)
            msg_type = data.get('type')
            target_id = data.get('target_id')

            # Фиксируем начало звонка, когда отправлен offer или ответ принят
            if msg_type in ['offer', 'answer'] and target_id:
                active_calls[user_id] = target_id
                active_calls[target_id] = user_id

            # Если пользователь сам нажал "Положить трубку" или "Отклонить"
            if msg_type in ['hangup', 'busy'] and target_id:
                # Очищаем информацию о звонке
                active_calls.pop(user_id, None)
                active_calls.pop(target_id, None)

                if target_id in active_connections:
                    await active_connections[target_id].send_text(
                        json.dumps({'type': msg_type, 'sender_id': user_id})
                    )
                continue

            # Стандартная пересылка WebRTC сигналов
            if target_id and target_id in active_connections:
                data['sender_id'] = user_id
                await active_connections[target_id].send_text(json.dumps(data))

    except WebSocketDisconnect:
        print(
            f'Пользователь {user_id} аварийно отключился (перезагрузка/обрыв сети)'
        )

        # КРИТИЧЕСКОЕ ИСПРАВЛЕНИЕ: Проверяем, был ли пользователь в звонке
        if user_id in active_calls:
            partner_id = active_calls[user_id]

            # Очищаем логи звонков на сервере
            active_calls.pop(user_id, None)
            active_calls.pop(partner_id, None)

            # Уведомляем собеседника, что связь оборвалась
            if partner_id in active_connections:
                try:
                    await active_connections[partner_id].send_text(
                        json.dumps({'type': 'hangup', 'sender_id': user_id})
                    )
                    print(
                        f'Отправлен hangup для {partner_id} из-за отключения {user_id}'
                    )
                except Exception:
                    pass

        # Удаляем пользователя из сети
        if user_id in active_connections:
            del active_connections[user_id]

        # Обновляем список пользователей для всех оставшихся
        await broadcast_user_list()
