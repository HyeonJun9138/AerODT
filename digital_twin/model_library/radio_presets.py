"""Reference bands and editable engineering assumptions for CommSim."""
NR = "https://www.etsi.org/deliver/etsi_ts/138100_138199/138104/15.14.00_60/ts_138104v151400p.pdf"
LTE = "https://www.etsi.org/deliver/etsi_ts/136100_136199/136104/18.05.00_60/ts_136104v180500p.pdf"
VHF = "https://www.faa.gov/documentLibrary/media/Advisory_Circular/AC_90-50D.pdf"
ADS_B = "https://www.faa.gov/air_traffic/technology/equipadsb/installation"


def _preset(service, label, frequency, bandwidth, height, power, horizontal, vertical,
            tilt, sensitivity, snr, source, source_url, assumptions):
    return dict(id=service, service=service, label=label, frequency_mhz=frequency,
                bandwidth_mhz=bandwidth, height_m=height, eirp_dbm=power, azimuth_deg=0,
                h_beam_deg=horizontal, v_beam_deg=vertical, tilt_deg=tilt,
                sensitivity_dbm=sensitivity, min_sinr_db=snr, noise_figure_db=7,
                source=source, source_url=source_url, assumptions=assumptions)


PRESETS = {
    p["id"]: p for p in [
        _preset("nr", "5G NR 상공 기지국", 3500, 20, 30, 43, 90, 25, -6, -96, 3,
                "3GPP TS 38.104, n78", NR, "n78 대역 안에서 택한 20 MHz 연구 채널. 출력, 빔, 수신 기준은 설계 가정."),
        _preset("lte", "LTE 상공 기지국", 1840, 10, 25, 43, 90, 25, -4, -99, 3,
                "3GPP TS 36.104, Band 3", LTE, "Band 3 하향 대역의 10 MHz 연구 채널. 출력, 빔, 수신 기준은 설계 가정."),
        _preset("vhf", "VHF 항공 음성 지상국", 127, .025, 15, 40, 360, 180, 0, -101, 10,
                "FAA AC 90-50D, 항공 VHF 채널 간격", VHF, "25 kHz 채널 간격을 등가 대역폭으로 가정. 동시 송신 시의 하향 가청 범위 추정."),
        _preset("adsb", "ADS-B 지상 수신소", 1090, 2, 15, 0, 360, 180, 0, -90, 6,
                "FAA, 1090ES", ADS_B, "항공기 송신 51 dBm, 수신 대역폭 2 MHz 가정. 수신소는 수동이며 메시지 충돌률은 별도."),
    ]
}

SOURCES = [
    {"title":"국토부, K-UAM 운용개념서 1.5 (§4-5 통신, 항법, 감시)", "url":"https://www.molit.go.kr/USR/NEWS/m_71/dtl.jsp?id=95091161"},
    {"title":"국토지리정보원, 국토정보플랫폼 지형 자료", "url":"https://map.ngii.go.kr/"},
    {"title":"국토교통부, GIS건물통합정보 WMS/WFS (국내 대체 자료)", "url":"https://www.data.go.kr/data/15123970/openapi.do"},
    {"title":"GEDTM30, 30 m 지면고 자료", "url":"https://doi.org/10.5069/G9BV7DT1"},
    {"title":"OpenStreetMap, 건물 윤곽과 속성, ODbL", "url":"https://www.openstreetmap.org/copyright"},
    {"title":"ITU-R P.525, 자유공간 감쇠", "url":"https://www.itu.int/rec/R-REC-P.525/"},
    {"title":"ITU-R P.526, 장애물 회절", "url":"https://www.itu.int/rec/R-REC-P.526-16-202511-I"},
    {"title":"ITU-R P.2040, 건축재와 반사 특성", "url":"https://www.itu.int/rec/R-REC-P.2040"},
    {"title":"3GPP TR 36.777, LTE 항공 단말 연구", "url":"https://portal.3gpp.org/desktopmodules/Specifications/SpecificationDetails.aspx?specificationId=3231"},
    {"title":"고흥 5G 상공망, 드론 고도 300–600 m 측정", "url":"https://news.sktelecom.com/180359"},
    {"title":"Izydorczyk 외, 실제 LTE망의 항공 단말 지향성 안테나 실험", "url":"https://arxiv.org/abs/2003.12010"},
]
