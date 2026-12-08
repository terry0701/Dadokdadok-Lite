[다독다독 Reading & Study Note - 지인 공유용 라이트 버전 배포 안내]

1. 압축을 풀면 나오는 파일 구성
   - index.html
   - styles.css
   - app.js
   - manifest.json
   - sw.js
   - icons 폴더 (앱 아이콘 3종)

2. 내 깃허브(GitHub)에 새 저장소로 3분 만에 배포하기
   1) GitHub 로그인 -> 우측 상단 [+] -> [New repository] 클릭
   2) Repository name에 예: reading-note 입력 -> Public 선택 -> [Create repository] 클릭
   3) 생성된 화면에서 [uploading an existing file] 링크 클릭
   4) 압축 푼 파일들(index.html, styles.css, app.js, manifest.json, sw.js, icons 폴더 통째로)을 드래그해서 올리고 하단 초록색 [Commit changes] 클릭
   5) 상단 [Settings] 탭 -> 왼쪽 메뉴 [Pages] 클릭 -> Branch 아래 [None]을 [main]으로 바꾸고 [Save] 클릭
   6) 1~2분 뒤 상단에 나타나는 https://내아이디.github.io/reading-note/ 링크로 접속!

3. 테스트 데이터 관련 안심 포인트
   - 이 앱은 서버 없이 '접속한 사람의 휴대폰 내부(localStorage)'에만 기록이 저장됩니다.
   - 내가 내 휴대폰에서 아무리 테스트 기록을 많이 넣어도, 지인이 같은 링크를 열면 지인 폰에는 100% 깨끗한 새 앱으로 열립니다!
   - 내 폰에서 테스트한 기록을 싹 지우고 싶을 때는 앱 우측 상단 [⚙️ 설정] -> 맨 아래 [⚠️ 이 기기의 모든 데이터 초기화] 버튼만 누르면 즉시 처음 상태로 비워집니다.