# 연결 설정

| Field | Value |
|---|---|
| Type | technical-design |
| Audience | operators / maintainers |
| Status | active |
| Source of truth | this document |
| Last reviewed | 2026-11-30 |

## 요구사항

운영자는 대시보드에서 입력을 유선 USB 또는 무선 Wi-Fi로 선택한다. 두 경로 모두 기존 6축 그래프와 타임스탬프 표시를 사용한다.

## 계약

연결 방식과 데모 모드는 저장을 눌렀을 때 적용된다. 연결 설정은 우측 상단의 X 또는 Esc로 닫으며 저장하지 않은 변경은 취소된다. 패널 바깥을 클릭하거나 USB 수신이 시작돼도 열린 상태를 유지한다.

### 유선 USB

로컬 주소에서 Web Serial을 지원하는 브라우저가 운영자가 선택한 포트를 115200 baud로 연다. USB 수집은 브라우저에서 실행한다. 센서 값은 UART0의 텍스트 행에서 읽고, DRDY가 없는 필드는 빈 시각으로 처리한다. 부팅 로그를 받은 경우 센서 모델과 버스를 표시한다.

USB를 연결하면 유효한 행이 들어오는 즉시 표시한다. **연결 해제** 또는 무선 모드 전환 시 브라우저가 포트를 닫는다. 장치가 분리되면 연결이 끊겼음을 표시한다. 장치 명령과 데모 토글은 무선 모드에 속한다. [Chrome Web Serial 문서](https://developer.chrome.com/docs/capabilities/serial)

### 무선 Wi-Fi

첫 화면은 무선 모드다. 대시보드는 수신기가 발견한 장치의 이름과 IPv4를 연결 요청으로 표시한다. 운영자는 수락 후 장치에 설정한 연결 키를 입력해 승인하거나 요청을 거절한다. 키 입력값은 승인 전송 때 화면에서 비운다. ESP32가 연결되면 수신기가 확인한 장치 IP를 표시한다.

수신기의 `ALLOW_MANUAL_DEVICE=1` 설정으로 직접 접속을 허용하면 PC IPv4와 포트, 복사용 `ws://<PC IPv4>:<포트>/imu`가 수동 연결 항목에 표시된다. 기본 무선 연결은 LAN 검색과 승인을 사용한다. 세션이 열린 후에는 기존 스트림 명령을 사용한다.

## 범위

WebSocket 서버의 세션과 명령은 [수신기 계약](01-receiver.md)이 정의한다. 연결 절차는 [로컬 대시보드 실행](../runbooks/local-dashboard.md)을 따른다.
