"""Вигадані довідки з реєстру речових прав (ДРРП) для тестів (FR-PRP-4). Жодних справжніх довідок.

Будова повторює справжні довідки 2024–2025 рр.: ті самі підписи полів, порядок, дві колонки
(підпис з 42,5 pt, значення зі 184,2 pt), перенесення рядків, номер сторінки й код унизу.
"""

from __future__ import annotations

from dataclasses import dataclass
from html import escape

FAKE_REGISTRAR = "приватний нотаріус Зразкова Марія Тестівна, Вигаданий міський нотаріальний округ"


@dataclass(frozen=True)
class FakeOwner:
    name: str
    share: str = "1/1"
    tax_id: str | None = "0000000000"
    # Старі записи мають після РНОКПП ще й паспорт та адресу проживання власника.
    with_passport: bool = False


DEFAULT_OWNER = FakeOwner("Тестова Ірина Вигаданівна")


def ownership_pdf(
    *,
    owners: tuple[FakeOwner, ...] = (DEFAULT_OWNER,),
    address: str = "Львівська обл., м. Львів, вулиця Тестова, будинок 3, квартира 12",
    object_type: str = "квартира, об'єкт житлової нерухомості: Так",
    description: str = "Загальна площа (кв.м): 50.6, житлова площа (кв.м): 25.8",
    formed_at: str = "04.12.2026 21:04:11",
    by_object: bool = True,
    old_registry: bool = False,
    arrested: bool = False,
) -> bytes:
    """`by_object=False` — довідка за особою: у ній може бути все майно людини.

    `old_registry` — право записане до 2013 р.: новий реєстр порожній,
    а в старому інші підписи полів.
    `arrested` — є запис про арешт (спеціальний розділ).
    """
    from weasyprint import HTML

    subject = "об’єкта нерухомого майна" if by_object else "суб’єкта"
    body = [
        _head(
            "Інформація з Державного реєстру речових прав на нерухоме майно та Реєстру прав "
            "власності на нерухоме майно, Державного реєстру Іпотек, Єдиного реєстру заборон "
            f"відчуження об’єктів нерухомого майна щодо {subject}"
        ),
        _row("Номер інформаційної довідки:", "000000001"),
        _row("Дата, час формування:", formed_at),
        _row(
            "Підстава формування інформаційної довідки:",
            f"пошук через веб-сайт: {owners[0].name.upper()}",
        ),
        _head("Параметри запиту"),
        _row(
            "Пошук в Державному реєстрі речових прав на нерухоме майно про:",
            "права власності, інші речові права, іпотеки, обтяження",
        ),
    ]
    if by_object:
        body.append(_row("Реєстраційний номер об’єкта нерухомого майна:", "0000000000001"))
    else:
        body += [
            _row("Тип особи:", "фізична особа"),
            _row("ПІБ:", owners[0].name),
            _row("РНОКПП:", owners[0].tax_id or ""),
            _row("Пошук за:", "повним співпадінням"),
        ]
    if old_registry:
        body.append(
            _nothing(
                "З ДЕРЖАВНОГО РЕЄСТРУ РЕЧОВИХ ПРАВ",
                "Державному реєстрі речових прав на нерухоме майно",
            )
        )
    else:
        body += [
            _head("ВІДОМОСТІ<br>З ДЕРЖАВНОГО РЕЄСТРУ РЕЧОВИХ ПРАВ"),
            _head("Актуальна інформація про об’єкт речових прав"),
            _row("Реєстраційний номер об’єкта нерухомого майна:", "0000000000001"),
            _row("Тип об’єкта:", object_type),
            _row("Опис об’єкта:", description),
            _row("Адреса:", address),
            _head("Актуальна інформація про речове право"),
        ]
        for number, owner in enumerate(owners, start=1):
            body += _right(number, owner, shared=len(owners) > 1)
        # Довідка за особою порожні розділи пропускає, без слова «відсутні».
        if by_object:
            body.append(_head("Відомості про державну реєстрацію іпотеки відсутні"))
            if not arrested:
                body.append(_head("Відомості про державну реєстрацію обтяжень відсутні"))
    if arrested:
        body += _arrest(owners[0])
    if old_registry:
        body += _old_registry(owners, address, object_type.split(",")[0])
    else:
        body.append(
            _nothing(
                "З РЕЄСТРУ ПРАВ ВЛАСНОСТІ НА НЕРУХОМЕ МАЙНО",
                "Реєстрі прав власності на нерухоме майно",
            )
        )
    body += [
        _nothing(
            "З ЄДИНОГО РЕЄСТРУ ЗАБОРОН ВІДЧУЖЕННЯ ОБ’ЄКТІВ НЕРУХОМОГО МАЙНА",
            "Єдиному державному реєстрі заборон відчуження об’єктів нерухомого майна",
        ),
        _nothing("З ДЕРЖАВНОГО РЕЄСТРУ ІПОТЕК", "Державному реєстрі іпотек"),
    ]
    html = f"<html><head><style>{_CSS}</style></head><body>{''.join(body)}</body></html>"
    return bytes(HTML(string=html).write_pdf())


# Кожен співвласник має свій запис про право зі своєю часткою.
def _right(number: int, owner: FakeOwner, *, shared: bool) -> list[str]:
    who = owner.name
    if owner.tax_id:
        who += f", реєстраційний номер облікової картки платника податків: {owner.tax_id}"
    if owner.with_passport:
        who += (
            ", паспорт громадянина України, серія та номер: ТТ000000, виданий 01.01.2000, "
            "видавець: Вигаданий РВ УМВС України"
        )
    if owner.tax_id or owner.with_passport:
        who += ", країна громадянства: Україна"
    if owner.with_passport:
        who += ", адреса: Україна, м. Вигадане, вулиця Інша, будинок 99, квартира 99"
    rows = [
        _bold(f"Номер відомостей про речове право: {number:08d}"),
        _row("Тип речового права:", "право власності"),
        _row("Дата, час державної реєстрації:", "21.03.2025 12:10:35"),
        _row("Державний реєстратор:", FAKE_REGISTRAR),
        _row(
            "Підстава внесення запису:",
            "Рішення про державну реєстрацію прав та їх обтяжень, індексний номер: 00000001 "
            f"від 21.03.2025 12:12:28, {FAKE_REGISTRAR}",
        ),
        _row(
            "Документи, подані для державної реєстрації:",
            "договір купівлі-продажу, серія та номер: 1, виданий 21.03.2025, "
            "видавець: Зразкова М.Т., приватний нотаріус",
        ),
    ]
    if shared:
        rows.append(_row("Вид спільної власності:", "спільна часткова"))
    rows += [_row("Розмір частки:", owner.share), _row("Власники:", who)]
    return rows


def _arrest(owner: FakeOwner) -> list[str]:
    return [
        _head("Актуальна інформація зі спеціального розділу"),
        _head("Актуальна інформація про державну реєстрацію обтяжень"),
        _bold("Номер запису про обтяження: 00000009 (спеціальний розділ)"),
        _row("Дата, час державної реєстрації:", "01.04.2025 10:00:00"),
        _row("Державний реєстратор:", FAKE_REGISTRAR),
        _row("Вид обтяження:", "арешт нерухомого майна"),
        _row(
            "Відомості про суб’єктів обтяження:",
            f"Особа, майно/права якої обтяжуються: {owner.name}",
        ),
        _row("Опис предмета обтяження:", "все нерухоме майно"),
    ]


# У старому реєстрі власник — окремі поля «ПІБ» і «РНОКПП», а частка зветься інакше.
def _old_registry(owners: tuple[FakeOwner, ...], address: str, kind: str) -> list[str]:
    rows = [
        _head("ВІДОМОСТІ<br>З РЕЄСТРУ ПРАВ ВЛАСНОСТІ НА НЕРУХОМЕ МАЙНО"),
        _head("ВІДОМОСТІ ПРО ОБ’ЄКТ НЕРУХОМОГО МАЙНА"),
        _bold("Реєстраційний номер майна: 00000001"),
        _bold(f"Тип майна: {kind}"),
        _bold(f"Адреса нерухомого майна: {address}"),
        _bold("Загальна площа (кв.м): 50,6, Житлова площа (кв.м): 25,8"),
        _bold("Номер запису: 1 в книзі: 1."),
        _head("ВІДОМОСТІ ПРО ПРАВА ВЛАСНОСТІ"),
    ]
    for owner in owners:
        code = (
            _row("РНОКПП:", owner.tax_id)
            if owner.tax_id
            else _row("Причина відсутності коду:", "інші причини")
        )
        rows += [
            _row("Дата прийняття рішення про державну реєстрацію:", "01.02.2008"),
            _row("Дата внесення запису:", "01.02.2008"),
            _row("ПІБ:", owner.name),
            code,
            _row("Форма власності:", "приватна"),
            _row("Частка власності:", owner.share),
            _row(
                "Підстава виникнення права власності:",
                "свідоцтво про право власності, 1, 01.02.2008, Вигадана міська рада",
            ),
        ]
    return [*rows, _head("Відомості про інші речові права відсутні")]


def _bold(text: str) -> str:
    return f'<p class="number">{escape(text)}</p>'


def _head(html: str) -> str:
    return f"<h1>{html}</h1>"


def _nothing(registry: str, where: str) -> str:
    return _head(f"ВІДОМОСТІ<br>{registry}") + _head(
        f"За вказаними параметрами запиту у {where} відомості відсутні"
    )


def _row(label: str, value: str) -> str:
    return f"<table><tr><th>{escape(label)}</th><td>{escape(value)}</td></tr></table>"


_CSS = """
@page {
  size: 595.28pt 841.89pt; margin: 17pt 42.5pt 66pt;
  @bottom-center { content: "стор. " counter(page) " з " counter(pages); font: 10pt serif }
  @bottom-right { content: "RRP-TEST00001"; font: 6pt serif; vertical-align: bottom;
                  padding-bottom: 8pt }
}
body { margin: 0; font: 10pt/10pt "Times New Roman", "Liberation Serif", serif }
h1, .number { margin: 0 0 5.7pt; font-size: 10pt; font-weight: bold }
h1 { text-align: center }
table { width: 100%; margin-bottom: 5.7pt; border-collapse: collapse; table-layout: fixed }
th, td { padding: 0; text-align: left; vertical-align: top }
th { width: 141.7pt; padding-right: 8pt; box-sizing: border-box; font-weight: normal }
"""
