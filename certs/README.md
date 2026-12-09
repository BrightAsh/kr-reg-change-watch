# 추가로 신뢰하는 중간 인증서

일부 수집 대상 사이트는 HTTPS 인증서를 보낼 때 **중간 인증서를 빠뜨립니다.**
브라우저와 Windows는 빠진 인증서를 알아서 받아 오지만, GitHub Actions(리눅스)의 curl·Node는 그러지 못해
`curl failed with code 60` / `unable to get local issuer certificate`로 수집이 실패합니다.

그래서 빠진 중간 인증서를 `extra-ca.pem`에 넣어 두고, 워크플로가 실행될 때 시스템(curl)과 Node(`NODE_EXTRA_CA_CERTS`)가 함께 신뢰하게 합니다.
보안 검사를 끄는 것이 아니라, 원래 서버가 보냈어야 할 인증서를 대신 채워 주는 것입니다.

| 인증서 | 필요한 사이트 | 발급(서명)한 루트 | 만료 | SHA-256 지문 |
| --- | --- | --- | --- | --- |
| TuringSign RSA Secure CA 2 | www.kdata.or.kr (한국데이터산업진흥원) | OISTE WISeKey Global Root GB CA (표준 루트) | 2030-05-26 | A6:F9:C9:67:EB:8A:A9:28:3A:1C:A6:49:B8:7B:76:47:20:E9:F5:C3:AF:A8:1C:15:06:76:F4:CA:36:E9:8C:F6 |

- 받은 곳: 사이트 인증서에 적힌 공식 배포 주소 `http://public.wisekey.com/crt/tsrsasecureca2.cer`
- 확인 방법: `openssl verify` 로 표준 루트 인증서에 의해 서명된 정상 인증서임을 확인했습니다 (2026-12-09).
- 새 사이트가 같은 문제를 일으키면, 그 사이트의 중간 인증서를 `extra-ca.pem` 뒤에 이어 붙이면 됩니다.
